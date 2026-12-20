import type { SyncHold } from "./backgroundSync";
import type { Connection } from "./connection";
import type { Pairing } from "./pairing";
import type { SyncRangeId } from "./settings";
import type { runSync, SyncResult } from "./sync";

/** "settings" is a failure that the app's system settings can fix. */
export type DailyOutcome = "done" | "skipped" | "failed" | "settings";

/** The native side of a scheduled run. */
export type DailyNative = {
  isDailySyncActive(run: number): Promise<boolean>;
  /** Tells Android a file got through, so a run it stops for taking too long is worth repeating today. */
  dailySyncProgressed(run: number): Promise<void>;
  saveDailyStatus(due: number, outcome: DailyOutcome, uploaded: number, message: string | null): Promise<void>;
  /** Says whether to try again later today. The run itself ends when its headless task does. */
  finishDailySync(run: number, retry: boolean): Promise<void>;
  addListener(
    event: "onDailySyncStopped",
    listener: (event: { run: number; outOfTime: boolean }) => void,
  ): { remove(): void };
};

export type DailyDeps = {
  native: DailyNative;
  loadPairing(): Promise<Pairing | null>;
  loadRange(): Promise<SyncRangeId>;
  hasAccess(): Promise<boolean>;
  probe(pairing: Pairing): Promise<Connection>;
  sync(pairing: Pairing, range: SyncRangeId, options: Parameters<typeof runSync>[1]): Promise<SyncResult>;
  /** Asks for a foreground service, which outlives the few minutes Android gives a scheduled job. */
  hold(controller: AbortController, onLost: () => void): SyncHold;
};

type Ending = {
  retry: boolean;
  /** Left out when there's nothing to tell: the app took over, or the phone was unpaired. */
  status?: { outcome: DailyOutcome; uploaded: number; message?: string };
};

/** What a sync that ran to its own end, rather than being stopped, means for today. */
export function endingOf(result: SyncResult): Ending {
  const { uploaded, failed } = result;
  if (result.stopped) return { retry: true, status: { outcome: "failed", uploaded, message: result.stopped } };
  const first = failed[0];
  if (!first) return { retry: false, status: { outcome: "done", uploaded } };
  const others = failed.length > 1 ? ` and ${failed.length - 1} more` : "";
  // The computer answered but these files wouldn't go: the same again in a few minutes won't help.
  return {
    retry: false,
    status: { outcome: "failed", uploaded, message: `Couldn't send ${first.filename}${others}: ${first.error}` },
  };
}

/** What a run that Android cut short means for today. */
export function stoppedEnding(outOfTime: boolean, uploaded: number): Ending {
  if (outOfTime && uploaded === 0) {
    return {
      retry: false,
      status: {
        outcome: "settings",
        uploaded,
        message:
          "A file took longer to send than Android allows in the background. Open Photomap to send it, or set the app's battery use to Unrestricted in Android's settings.",
      },
    };
  }
  return { retry: true, status: { outcome: "failed", uploaded, message: "Android stopped the sync before it finished." } };
}

/** Scheduled runs, and their place behind syncs started in the app: those always go first. */
export function createDailySync(deps: DailyDeps) {
  const { native } = deps;
  let foreground = false;
  let scheduled: { controller: AbortController; done: Promise<unknown> } | null = null;

  async function attempt(run: number, controller: AbortController): Promise<Ending> {
    const { signal } = controller;
    let hold: SyncHold | undefined;
    let uploaded = 0;
    /** Set once Android ends the job. The run only goes on from there under a foreground service. */
    let stopped: { outOfTime: boolean } | null = null;
    const subscription = native.addListener("onDailySyncStopped", (event) => {
      if (event.run !== run) return;
      stopped = event;
      if (!hold?.held()) controller.abort();
    });
    const cutShort = () => (stopped ? stoppedEnding(stopped.outOfTime, uploaded) : { retry: true });

    try {
      if (!(await native.isDailySyncActive(run))) return { retry: true };
      const pairing = await deps.loadPairing();
      if (!pairing) return { retry: false };
      const [access, range] = await Promise.all([deps.hasAccess(), deps.loadRange()]);
      if (!access) {
        const message = "Photomap needs access to your photos and videos to sync them.";
        return { retry: false, status: { outcome: "settings", uploaded, message } };
      }
      if (signal.aborted) return cutShort();
      const connection = await deps.probe(pairing);
      if (signal.aborted) return cutShort();
      if (connection.state === "unpaired") {
        const message = `${pairing.name} no longer accepts this phone. Scan its code again.`;
        return { retry: false, status: { outcome: "failed", uploaded, message } };
      }
      if (connection.state !== "online") {
        const message = connection.state === "offline" ? connection.reason : `Can't reach ${pairing.name}.`;
        return { retry: true, status: { outcome: "failed", uploaded, message } };
      }
      const result = await deps.sync(pairing, range, {
        signal,
        smallestFirst: true,
        onProgress: (progress) => {
          if (progress.phase !== "uploading" || signal.aborted) return;
          // Asked for only once there's something to send, so a night with nothing new shows no notification.
          if (progress.done < progress.total) {
            hold ??= deps.hold(controller, () => {
              if (stopped) controller.abort();
            });
          }
          const sent = progress.done - progress.failed;
          if (sent > uploaded) {
            if (uploaded === 0) void native.dailySyncProgressed(run).catch(() => {});
            uploaded = sent;
          }
        },
      });
      uploaded = result.uploaded;
      return signal.aborted && result.cancelled ? cutShort() : endingOf(result);
    } catch (error) {
      if (signal.aborted) return cutShort();
      const message = error instanceof Error ? error.message : String(error);
      return { retry: true, status: { outcome: "failed", uploaded, message } };
    } finally {
      subscription.remove();
      hold?.release();
    }
  }

  return {
    async task({ run, due }: { run: number; due: number }) {
      // Look again later: whatever is running now may not get through everything.
      if (foreground || scheduled) return native.finishDailySync(run, true);
      const controller = new AbortController();
      const done = attempt(run, controller);
      scheduled = { controller, done };
      const { retry, status } = await done.finally(() => {
        scheduled = null;
      });
      if (status) {
        if (status.outcome !== "done") console.warn("Daily photo sync didn't finish:", status.message);
        await native.saveDailyStatus(due, status.outcome, status.uploaded, status.message ?? null).catch(() => {});
      }
      await native.finishDailySync(run, retry);
    },

    claimForegroundSync() {
      if (foreground) return null;
      foreground = true;
      scheduled?.controller.abort();
      return {
        ready: scheduled?.done,
        release: () => {
          foreground = false;
        },
      };
    },

    async finishBeforeUnpair() {
      scheduled?.controller.abort();
      await scheduled?.done;
    },
  };
}
