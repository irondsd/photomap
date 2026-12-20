import { requireOptionalNativeModule } from "expo";
import { getPermissionsAsync } from "expo-media-library";
import { AppRegistry, PermissionsAndroid, Platform } from "react-native";
import { keepSyncRunning, type SyncService } from "./backgroundSync";
import { probe } from "./connection";
import { createDailySync, type DailyNative, type DailyOutcome } from "./dailyRun";
import { loadPairing, loadSyncRange } from "./settings";
import { syncLibrary } from "./syncRunner";

export type DailySchedule = { enabled: boolean; minute: number; skipLowBattery: boolean };

/** How the last scheduled sync went, including its retries. */
export type DailyStatus = { at: number; outcome: DailyOutcome; uploaded: number; message: string | null };

type Scheduler = DailyNative & {
  getDailySchedule(): Promise<DailySchedule>;
  setDailySchedule(enabled: boolean, minute: number, skipLowBattery: boolean): Promise<void>;
  getDailyStatus(): Promise<DailyStatus | null>;
};

/** Longer than when someone is waiting: a computer woken by the network needs a few seconds. */
const PROBE_TIMEOUT_MS = 10_000;

const native = Platform.OS === "android" ? requireOptionalNativeModule<Partial<Scheduler>>("PhotomapSyncService") : null;
// Also allow this bundle to run on Android builds from before scheduling reported its outcome.
export const scheduler = native?.getDailyStatus ? (native as Scheduler) : null;

const daily = createDailySync({
  native: scheduler as Scheduler,
  loadPairing,
  loadRange: loadSyncRange,
  hasAccess: async () => (await getPermissionsAsync(false, ["photo", "video"])).granted,
  probe: (pairing) => probe(pairing, PROBE_TIMEOUT_MS),
  sync: syncLibrary,
  hold: (controller, onLost) => keepSyncRunning(native as unknown as SyncService, controller, onLost),
});

export const { claimForegroundSync, finishBeforeUnpair } = daily;

if (scheduler) AppRegistry.registerHeadlessTask("PhotomapDailySync", () => daily.task);

/** Daily syncs that keep failing are reported in a notification, which Android 13 asks about first. */
export async function requestNotifications() {
  if (Platform.OS !== "android" || Number(Platform.Version) < 33) return;
  await PermissionsAndroid.request("android.permission.POST_NOTIFICATIONS").catch(() => {});
}
