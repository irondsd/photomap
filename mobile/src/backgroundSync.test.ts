import { expect, test } from "bun:test";
import { keepSyncRunning, waitForSync, type SyncService } from "./backgroundSync";
import { runSync } from "./sync";

function setup(denied = false) {
  const controller = new AbortController();
  const notices: string[] = [];
  const stops: number[] = [];
  let id = 0;
  let finished = false;
  let emit!: Parameters<SyncService["addListener"]>[1];
  const service: SyncService = {
    async start(run) {
      id = run;
      if (denied) throw new Error("Background start denied");
    },
    async stop(run) {
      stops.push(run);
    },
    addListener(_, listener) {
      emit = listener;
      return { remove() { emit = () => {}; } };
    },
  };
  const hold = keepSyncRunning(service, controller, (text) => notices.push(text));
  const task = waitForSync({ id }).then(() => { finished = true; });
  return { controller, hold, release: hold.release, task, id, notices, stops, finished: () => finished, emit };
}

test("one headless task covers checking and successive uploads", async () => {
  const run = setup();
  const items = ["1", "2"].map((id) => ({ id, filename: id, takenAt: 1, kind: "photo" as const }));
  const uploaded: string[] = [];
  await Promise.resolve();
  expect(run.hold.held()).toBe(true);
  await runSync({
    async listPage() { return { items, count: items.length }; },
    async check() { return items.map(({ id }) => id); },
    async upload({ id }) {
      expect(run.finished()).toBe(false);
      expect(run.stops).toEqual([]);
      uploaded.push(id);
    },
  }, { signal: run.controller.signal, onProgress() {} });
  expect(uploaded).toEqual(["1", "2"]);
  run.release();
  expect(run.hold.held()).toBe(false);
  await run.task;
  expect(run.stops).toEqual([run.id]);
});

test("cancellation releases immediately and finally can safely release again", async () => {
  const run = setup();
  run.controller.abort();
  await run.task;
  run.release();
  expect(run.stops).toEqual([run.id]);
  expect(run.notices).toEqual([]);
});

test("Android timeout aborts only its own run", async () => {
  const run = setup();
  run.emit({ id: run.id - 1, timeout: true });
  expect(run.controller.signal.aborted).toBe(false);
  run.emit({ id: run.id, timeout: true });
  await run.task;
  expect(run.controller.signal.aborted).toBe(true);
  expect(run.notices[0]).toContain("limit");
});

test("start and promotion failures leave foreground sync available", async () => {
  for (const denied of [true, false]) {
    const run = setup(denied);
    if (!denied) run.emit({ id: run.id, timeout: false });
    await run.task;
    expect(run.controller.signal.aborted).toBe(false);
    expect(run.hold.held()).toBe(false);
    expect(run.notices[0]).toContain("Keep Photomap open");
    expect(run.stops).toEqual([run.id]);
  }
});
