import { requireOptionalNativeModule } from "expo";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppRegistry, Platform } from "react-native";
import { keepSyncRunning, waitForSync, type SyncService } from "./backgroundSync";
import type { SyncNotice } from "./bridge";
import { claimForegroundSync } from "./dailySync";
import { requestLibraryAccess } from "./library";
import type { Pairing } from "./pairing";
import { loadSyncRange, saveSyncRange, SYNC_RANGES, type SyncRangeId } from "./settings";
import type { SyncProgress, SyncResult } from "./sync";
import { syncLibrary } from "./syncRunner";

const service = Platform.OS === "android" ? requireOptionalNativeModule<SyncService>("PhotomapSyncService") : null;
if (service) AppRegistry.registerHeadlessTask("PhotomapSync", () => waitForSync);

const KEEP_AWAKE = "sync";

/** Coming back to the app within this long of the last run doesn't start another by itself. */
export const AUTO_SYNC_GAP_MS = 60_000;

export type SyncState = {
  range: SyncRangeId;
  running: boolean;
  auto: boolean;
  run: number;
  progress: SyncProgress | null;
  result: SyncResult | null;
  notice: SyncNotice | null;
  finishedAt: number | null;
};

export type SyncController = {
  state: SyncState;
  /** Starts a run unless one is going. `auto` runs also skip if the last one just ended. */
  start(auto: boolean): void;
  stop(): void;
  setRange(id: string): void;
};

/** Runs syncs to the paired computer and keeps what the UI needs to show about them. */
export function useSync(
  pairing: Pairing,
  onStopped: (result: SyncResult) => void,
  /** The app may read the library, which the first run asks for. */
  onAccess: () => void,
): SyncController {
  const [state, setState] = useState<SyncState>({
    range: "30d",
    running: false,
    auto: false,
    run: 0,
    progress: null,
    result: null,
    notice: null,
    finishedAt: null,
  });
  const latest = useRef(state);
  const abort = useRef<AbortController | null>(null);
  /** When the last run ended, kept outside state so a start right after it already sees it. */
  const finished = useRef<number | null>(null);
  const loaded = useRef<Promise<void> | null>(null);
  const stopped = useRef(onStopped);
  useLayoutEffect(() => {
    latest.current = state;
    stopped.current = onStopped;
  }, [state, onStopped]);

  useEffect(() => {
    loaded.current ??= loadSyncRange().then((range) => setState((s) => ({ ...s, range })));
  }, []);

  const update = (patch: Partial<SyncState>) => setState((s) => ({ ...s, ...patch }));

  const start = useCallback(
    async (auto: boolean) => {
      // Set synchronously below, so two quick calls can't both start.
      if (abort.current) return;
      if (auto && finished.current !== null && Date.now() - finished.current < AUTO_SYNC_GAP_MS) return;
      const claim = claimForegroundSync();
      if (!claim) return;
      const controller = new AbortController();
      abort.current = controller;

      update({
        running: true,
        auto,
        run: latest.current.run + 1,
        progress: { phase: "checking", scanned: 0, missing: 0 },
        result: null,
        notice: null,
      });
      let result: SyncResult | null = null;
      let release: (() => void) | undefined;
      let warning: string | undefined;
      try {
        // Android requires the service request while the app is still visible.
        if (Platform.OS === "android") {
          release = keepSyncRunning(service, controller, (text) => {
            warning = text;
            update({ notice: { text } });
          }).release;
        }
        await claim.ready?.catch(() => {});
        await loaded.current;
        if (controller.signal.aborted) return;
        const access = await requestLibraryAccess();
        if (access === "denied") {
          update({
            notice: { text: "Photomap needs access to your photos and videos to sync them.", settings: true },
          });
          return;
        }
        onAccess();
        if (access === "limited" && !warning) update({ notice: { text: "You've allowed only some photos, so only those sync." } });
        if (controller.signal.aborted) return;
        await activateKeepAwakeAsync(KEEP_AWAKE).catch(() => {});
        result = await syncLibrary(pairing, latest.current.range, {
          onProgress: (progress) => update({ progress }),
          signal: controller.signal,
        });
        update({ result });
      } catch (e) {
        update({ notice: { text: e instanceof Error ? e.message : String(e) } });
      } finally {
        release?.();
        claim.release();
        abort.current = null;
        finished.current = Date.now();
        update({ running: false, progress: null, finishedAt: finished.current });
        void deactivateKeepAwake(KEEP_AWAKE).catch(() => {});
        if (result?.stopped) stopped.current(result);
      }
    },
    [pairing, onAccess],
  );

  const stop = useCallback(() => abort.current?.abort(), []);

  const setRange = useCallback((id: string) => {
    const range = SYNC_RANGES.find((r) => r.id === id)?.id;
    if (!range || abort.current) return;
    update({ range });
    void saveSyncRange(range);
  }, []);

  // Unmounting (unpairing, going offline) ends a run rather than leaving it uploading unseen.
  useEffect(() => () => abort.current?.abort(), []);

  const startNow = useCallback((auto: boolean) => void start(auto), [start]);
  return { state, start: startNow, stop, setRange };
}
