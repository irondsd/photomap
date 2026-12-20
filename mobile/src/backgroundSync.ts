export type SyncService = {
  start(id: number): Promise<void>;
  stop(id: number): Promise<void>;
  addListener(event: "onServiceStopped", listener: (event: { id: number; timeout: boolean }) => void): {
    remove(): void;
  };
};

export type SyncHold = {
  /** Whether the foreground service was started and hasn't stopped since. */
  held(): boolean;
  release(): void;
};

let nextId = 0;
const tasks = new Map<number, Promise<void>>();

// The headless task shares the existing queue's lifetime. It never starts a second sync.
export async function waitForSync({ id }: { id: number }) {
  await tasks.get(id);
}

export function keepSyncRunning(
  service: SyncService | null,
  controller: AbortController,
  notify: (text: string) => void,
): SyncHold {
  const id = ++nextId;
  const unavailable = () => notify("Android couldn't keep sync running in the background. Keep Photomap open.");
  if (!service) {
    unavailable();
    return { held: () => false, release() {} };
  }

  let started = false;
  let finish!: () => void;
  const task = new Promise<void>((resolve) => {
    finish = resolve;
  });
  tasks.set(id, task);
  const subscription = service.addListener("onServiceStopped", (event) => {
    if (event.id !== id) return;
    if (event.timeout) {
      started = false;
      notify("Android reached its background sync limit. Open Photomap to continue syncing.");
      controller.abort();
    } else {
      release();
      unavailable();
    }
  });

  const release = () => {
    if (!tasks.delete(id)) return;
    controller.signal.removeEventListener("abort", release);
    subscription.remove();
    finish();
    void service.stop(id).catch(() => {});
  };

  controller.signal.addEventListener("abort", release);
  void service.start(id).then(
    () => {
      started = true;
    },
    () => {
      if (tasks.has(id)) unavailable();
      release();
    },
  );
  return { held: () => started && tasks.has(id), release };
}
