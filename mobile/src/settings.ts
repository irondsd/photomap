import * as SecureStore from "expo-secure-store";
import { changeExcluded } from "./folders";
import type { Pairing } from "./pairing";

const PAIRING = "pairing";
const SYNC_FROM = "syncFrom";
const EXCLUDED_FOLDERS = "excludedFolders";

/** How far back a sync looks. The server skips what it already has, so a long range only costs a longer check. */
export const SYNC_RANGES = [
  { id: "7d", label: "7 days", days: 7 },
  { id: "30d", label: "30 days", days: 30 },
  { id: "90d", label: "90 days", days: 90 },
  { id: "1y", label: "1 year", days: 365 },
  { id: "all", label: "Everything", days: null },
] as const;

export type SyncRangeId = (typeof SYNC_RANGES)[number]["id"];

export function rangeStart(id: SyncRangeId, now = Date.now()): number {
  const days = SYNC_RANGES.find((r) => r.id === id)?.days ?? null;
  return days === null ? 0 : now - days * 24 * 60 * 60 * 1000;
}

export async function loadPairing(): Promise<Pairing | null> {
  const raw = await SecureStore.getItemAsync(PAIRING);
  return raw ? (JSON.parse(raw) as Pairing) : null;
}

export async function savePairing(pairing: Pairing | null): Promise<void> {
  if (pairing) await SecureStore.setItemAsync(PAIRING, JSON.stringify(pairing));
  else await SecureStore.deleteItemAsync(PAIRING);
}

export async function loadSyncRange(): Promise<SyncRangeId> {
  const raw = await SecureStore.getItemAsync(SYNC_FROM);
  return SYNC_RANGES.some((r) => r.id === raw) ? (raw as SyncRangeId) : "30d";
}

export async function saveSyncRange(id: SyncRangeId): Promise<void> {
  await SecureStore.setItemAsync(SYNC_FROM, id);
}

/** The latest choice of folders, including one still being saved: a sync that starts meanwhile waits for it. */
let excluded: Promise<ReadonlySet<string>> | null = null;

function keepExcluded(next: Promise<ReadonlySet<string>>) {
  excluded = next;
  next.catch(() => {
    if (excluded === next) excluded = null;
  });
  return next;
}

/** Ids of the folders that don't sync. */
export function loadExcludedFolders(): Promise<ReadonlySet<string>> {
  return (
    excluded ??
    keepExcluded(
      SecureStore.getItemAsync(EXCLUDED_FOLDERS).then((raw) => new Set(raw ? (JSON.parse(raw) as string[]) : [])),
    )
  );
}

/** Turns folders on or off for syncing, and gives the ids of all that are then off. */
export function saveFoldersOn(ids: string[], on: boolean): Promise<ReadonlySet<string>> {
  return keepExcluded(
    loadExcludedFolders().then(async (current) => {
      const next = changeExcluded(current, ids, on);
      await SecureStore.setItemAsync(EXCLUDED_FOLDERS, JSON.stringify([...next]));
      return next;
    }),
  );
}
