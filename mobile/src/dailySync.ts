import { requireOptionalNativeModule } from "expo";
import { getPermissionsAsync } from "expo-media-library";
import { AppRegistry, Platform } from "react-native";
import { probe } from "./connection";
import { loadPairing, loadSyncRange } from "./settings";
import { syncLibrary } from "./syncRunner";

export type DailySchedule = { enabled: boolean; minute: number; skipLowBattery: boolean };

type Scheduler = {
  getDailySchedule(): Promise<DailySchedule>;
  setDailySchedule(enabled: boolean, minute: number, skipLowBattery: boolean): Promise<void>;
  isDailySyncActive(run: number): Promise<boolean>;
  addListener(event: "onDailySyncStopped", listener: (event: { run: number }) => void): { remove(): void };
};

const native = Platform.OS === "android" ? requireOptionalNativeModule<Partial<Scheduler>>("PhotomapSyncService") : null;
// Also allow this bundle to run on Android builds from before scheduling was added.
export const scheduler = native?.getDailySchedule ? (native as Scheduler) : null;

let foreground = false;
let scheduled: { controller: AbortController; done: Promise<void> } | null = null;

export function claimForegroundSync() {
  if (foreground) return null;
  foreground = true;
  scheduled?.controller.abort();
  return {
    ready: scheduled?.done,
    release: () => {
      foreground = false;
    },
  };
}

export async function finishBeforeUnpair() {
  scheduled?.controller.abort();
  await scheduled?.done;
}

if (scheduler) {
  const service = scheduler;
  AppRegistry.registerHeadlessTask("PhotomapDailySync", () => async ({ run }: { run: number }) => {
    if (foreground || scheduled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const subscription = service.addListener("onDailySyncStopped", (event) => {
      if (event.run === run) controller.abort();
    });
    const done = (async () => {
      if (!(await service.isDailySyncActive(run))) return;
      const pairing = await loadPairing();
      if (!pairing || signal.aborted) return;
      const [access, range] = await Promise.all([getPermissionsAsync(false, ["photo", "video"]), loadSyncRange()]);
      if (!access.granted || signal.aborted) return;
      const connection = await probe(pairing);
      if (connection.state !== "online" || signal.aborted) return;
      await syncLibrary(pairing, range, { signal, onProgress: () => {} });
    })();
    scheduled = { controller, done };
    try {
      await done;
    } catch (error) {
      console.warn("Daily photo sync ended early", error);
    } finally {
      subscription.remove();
      scheduled = null;
    }
  });
}
