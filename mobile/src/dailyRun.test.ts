import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createDailySync, type DailyDeps } from "./dailyRun";
import type { SyncProgress, SyncResult } from "./sync";

const pairing = { v: 1 as const, url: "http://192.168.1.20:4748", token: "t", name: "MacBook" };
const result = (patch: Partial<SyncResult> = {}): SyncResult => ({
  scanned: 5,
  present: 5,
  uploaded: 0,
  failed: [],
  cancelled: false,
  ...patch,
});
const uploading = (done: number, total: number, failed = 0): SyncProgress => ({
  phase: "uploading",
  done,
  total,
  failed,
  current: "a.jpg",
  bytesSent: 0,
  bytesTotal: 0,
});

beforeEach(() => {
  spyOn(console, "warn").mockImplementation(() => {});
});

/** A fake phone. `unrestricted` is whether Android grants the foreground service. */
function setup(overrides: Partial<DailyDeps> = {}, unrestricted = false) {
  const log = {
    saved: [] as unknown[][],
    finished: [] as [number, boolean][],
    progressed: 0,
    holds: 0,
    released: 0,
    listeners: 0,
  };
  let stop!: (event: { run: number; outOfTime: boolean }) => void;
  let lose!: () => void;
  let held = false;
  const deps: DailyDeps = {
    native: {
      isDailySyncActive: async () => true,
      dailySyncProgressed: async () => void log.progressed++,
      saveDailyStatus: async (...args) => void log.saved.push(args),
      finishDailySync: async (run, retry) => void log.finished.push([run, retry]),
      addListener(_, listener) {
        stop = listener;
        log.listeners++;
        return { remove: () => void log.listeners-- };
      },
    },
    loadPairing: async () => pairing,
    loadRange: async () => "30d",
    hasAccess: async () => true,
    probe: async () => ({ state: "online", name: "MacBook" }),
    sync: async () => result(),
    hold(_, onLost) {
      log.holds++;
      held = unrestricted;
      lose = () => {
        held = false;
        onLost();
      };
      return { held: () => held, release: () => void log.released++ };
    },
    ...overrides,
  };
  return { daily: createDailySync(deps), log, stop: (e: Parameters<typeof stop>[0]) => stop(e), lose: () => lose() };
}

/** A sync that reports `sent` files of 3, then uploads until it's stopped or `finish` is called. */
function longSync(sent: number) {
  let finish!: () => void;
  let started!: () => void;
  const ready = new Promise<void>((r) => (started = r));
  const sync: DailyDeps["sync"] = (_pairing, _range, { onProgress, signal }) =>
    new Promise((resolve) => {
      finish = () => resolve(result({ uploaded: 3 }));
      signal.addEventListener("abort", () => resolve(result({ uploaded: sent, cancelled: true })));
      onProgress(uploading(sent, 3));
      started();
    });
  return { sync, ready, finish: () => finish() };
}

describe("a scheduled run", () => {
  test("that finishes is recorded and not repeated", async () => {
    const { daily, log } = setup({ sync: async () => result({ uploaded: 4 }) });
    await daily.task({ run: 1, due: 100 });
    expect(log.saved).toEqual([[100, "done", 4, null]]);
    expect(log.finished).toEqual([[1, false]]);
    expect(log.listeners).toBe(0);
  });

  test("tries again later when the computer is asleep", async () => {
    const { daily, log } = setup({ probe: async () => ({ state: "offline", reason: "Can't reach MacBook." }) });
    await daily.task({ run: 1, due: 100 });
    expect(log.saved).toEqual([[100, "failed", 0, "Can't reach MacBook."]]);
    expect(log.finished).toEqual([[1, true]]);
  });

  test("tries again later when the connection drops halfway, or something throws", async () => {
    const lost = setup({ sync: async () => result({ uploaded: 2, stopped: "Lost the connection" }) });
    await lost.daily.task({ run: 1, due: 100 });
    expect(lost.log.saved).toEqual([[100, "failed", 2, "Lost the connection"]]);
    expect(lost.log.finished).toEqual([[1, true]]);

    const broken = setup({
      sync: async () => {
        throw new Error("Library is busy");
      },
    });
    await broken.daily.task({ run: 1, due: 100 });
    expect(broken.log.saved).toEqual([[100, "failed", 0, "Library is busy"]]);
    expect(broken.log.finished).toEqual([[1, true]]);
  });

  test("waits for the next day when trying again can't help", async () => {
    const cases: [Partial<DailyDeps>, string, string][] = [
      [{ hasAccess: async () => false }, "settings", "access"],
      [{ probe: async () => ({ state: "unpaired" }) }, "failed", "Scan its code"],
      [
        { sync: async () => result({ failed: ["a.jpg", "b.jpg"].map((filename) => ({ filename, error: "Refused" })) }) },
        "failed",
        "a.jpg and 1 more: Refused",
      ],
    ];
    for (const [overrides, outcome, message] of cases) {
      const { daily, log } = setup(overrides);
      await daily.task({ run: 1, due: 100 });
      expect(log.saved[0]?.[1]).toBe(outcome);
      expect(log.saved[0]?.[3]).toContain(message);
      expect(log.finished).toEqual([[1, false]]);
    }
  });

  test("says nothing about a phone that isn't paired", async () => {
    const { daily, log } = setup({ loadPairing: async () => null });
    await daily.task({ run: 1, due: 100 });
    expect(log.saved).toEqual([]);
    expect(log.finished).toEqual([[1, false]]);
  });

  test("asks for the foreground service only when there's something to send", async () => {
    const idle = setup({
      sync: async (_p, _r, { onProgress }) => {
        onProgress({ phase: "checking", scanned: 5, missing: 0 });
        onProgress(uploading(0, 0));
        return result();
      },
    });
    await idle.daily.task({ run: 1, due: 100 });
    expect(idle.log.holds).toBe(0);

    const busy = setup({
      sync: async (_p, _r, { onProgress, smallestFirst }) => {
        expect(smallestFirst).toBe(true);
        onProgress(uploading(0, 2));
        onProgress(uploading(1, 2, 1));
        expect(busy.log.progressed).toBe(0);
        onProgress(uploading(2, 2, 1));
        return result({ uploaded: 1 });
      },
    });
    await busy.daily.task({ run: 1, due: 100 });
    expect(busy.log).toMatchObject({ holds: 1, released: 1, progressed: 1 });
  });
});

describe("when Android ends the job", () => {
  test("the run stops, keeps its count and goes on later", async () => {
    const { sync, ready } = longSync(2);
    const { daily, log, stop } = setup({ sync });
    const task = daily.task({ run: 1, due: 100 });
    await ready;
    stop({ run: 1, outOfTime: true });
    await task;
    expect(log.saved).toEqual([[100, "failed", 2, "Android stopped the sync before it finished."]]);
    expect(log.finished).toEqual([[1, true]]);
  });

  test("a file too long for the time limit isn't started over all day", async () => {
    const { sync, ready } = longSync(0);
    const { daily, log, stop } = setup({ sync });
    const task = daily.task({ run: 1, due: 100 });
    await ready;
    stop({ run: 1, outOfTime: true });
    await task;
    expect(log.saved[0]?.[1]).toBe("settings");
    expect(log.saved[0]?.[3]).toContain("Unrestricted");
    expect(log.finished).toEqual([[1, false]]);
  });

  test("another run's end is ignored", async () => {
    const { sync, ready, finish } = longSync(1);
    const { daily, log, stop } = setup({ sync });
    const task = daily.task({ run: 2, due: 100 });
    await ready;
    stop({ run: 1, outOfTime: true });
    finish();
    await task;
    expect(log.saved).toEqual([[100, "done", 3, null]]);
  });

  test("a run with a foreground service carries on to the end", async () => {
    const { sync, ready, finish } = longSync(0);
    const { daily, log, stop } = setup({ sync }, true);
    const task = daily.task({ run: 1, due: 100 });
    await ready;
    stop({ run: 1, outOfTime: true });
    // Android may start the retry meanwhile: it leaves the run alone and looks again later.
    await daily.task({ run: 2, due: 100 });
    expect(log.finished).toEqual([[2, true]]);
    finish();
    await task;
    expect(log.saved).toEqual([[100, "done", 3, null]]);
    expect(log.released).toBe(1);
  });

  test("losing the foreground service after that stops the run", async () => {
    const { sync, ready } = longSync(1);
    const { daily, log, stop, lose } = setup({ sync }, true);
    const task = daily.task({ run: 1, due: 100 });
    await ready;
    stop({ run: 1, outOfTime: true });
    lose();
    await task;
    expect(log.saved[0]?.slice(0, 3)).toEqual([100, "failed", 1]);
  });
});

describe("a sync started in the app", () => {
  test("takes over from a scheduled one, which looks again later without reporting a failure", async () => {
    const { sync, ready } = longSync(1);
    const { daily, log } = setup({ sync });
    const task = daily.task({ run: 1, due: 100 });
    await ready;
    const claim = daily.claimForegroundSync();
    expect(daily.claimForegroundSync()).toBeNull();
    await claim?.ready;
    await task;
    expect(log.saved).toEqual([]);
    expect(log.finished).toEqual([[1, true]]);
  });

  test("keeps scheduled runs out until it's over", async () => {
    const { daily, log } = setup();
    const claim = daily.claimForegroundSync();
    await daily.task({ run: 1, due: 100 });
    expect(log.saved).toEqual([]);
    expect(log.finished).toEqual([[1, true]]);
    claim?.release();
    await daily.task({ run: 2, due: 100 });
    expect(log.saved).toEqual([[100, "done", 0, null]]);
  });
});

test("unpairing waits for a scheduled run to stop", async () => {
  const { sync, ready } = longSync(1);
  const { daily, log } = setup({ sync });
  const task = daily.task({ run: 1, due: 100 });
  await ready;
  await daily.finishBeforeUnpair();
  await task;
  expect(log.saved).toEqual([]);
});
