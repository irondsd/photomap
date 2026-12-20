import { check } from "./api";
import { listSince } from "./library";
import type { Pairing } from "./pairing";
import { rangeStart, type SyncRangeId } from "./settings";
import { runSync } from "./sync";
import { uploadItem } from "./transfer";

export function syncLibrary(pairing: Pairing, range: SyncRangeId, options: Parameters<typeof runSync>[1]) {
  const since = rangeStart(range);
  return runSync(
    {
      listPage: (offset, limit) => listSince(since, offset, limit),
      check: (items) => check(pairing, items, options.signal),
      upload: (...args) => uploadItem(pairing, ...args),
    },
    options,
  );
}
