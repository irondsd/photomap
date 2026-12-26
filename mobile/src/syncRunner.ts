import { check } from "./api";
import { listSince } from "./library";
import type { Pairing } from "./pairing";
import { loadExcludedFolders, rangeStart, type SyncRangeId } from "./settings";
import { runSync } from "./sync";
import { uploadItem } from "./transfer";

export async function syncLibrary(pairing: Pairing, range: SyncRangeId, options: Parameters<typeof runSync>[1]) {
  const since = rangeStart(range);
  const excluded = await loadExcludedFolders();
  return runSync(
    {
      listPage: (offset, limit) => listSince(since, excluded, offset, limit),
      check: (items) => check(pairing, items, options.signal),
      upload: (...args) => uploadItem(pairing, ...args),
    },
    options,
  );
}
