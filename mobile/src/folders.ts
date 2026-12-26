import type { LibraryItem } from "./sync";

/** A folder on the phone with photos or videos in it. */
export type PhoneFolder = {
  id: string;
  name: string;
  /** Where it is on the phone, e.g. "DCIM/Camera". Empty for the top of its storage. */
  path: string;
  /** Photos and videos in it, whenever they were taken. */
  count: number;
};

/** The folders left out of syncs after turning `ids` on or off. Only these are kept, so a new folder syncs. */
export function changeExcluded(excluded: ReadonlySet<string>, ids: string[], on: boolean): ReadonlySet<string> {
  const next = new Set(excluded);
  for (const id of ids) {
    if (on) next.delete(id);
    else next.add(id);
  }
  return next;
}

/**
 * The items outside the excluded folders. `foldersBetween` gives the folder of everything taken in a
 * stretch of time, by MediaStore id, which is the last part of an item's own.
 */
export async function withoutExcluded(
  items: LibraryItem[],
  excluded: ReadonlySet<string>,
  foldersBetween: (from: number, to: number) => Promise<Record<string, string>>,
): Promise<LibraryItem[]> {
  if (excluded.size === 0 || items.length === 0) return items;
  let from = Infinity;
  let to = -Infinity;
  for (const { takenAt } of items) {
    from = Math.min(from, takenAt);
    to = Math.max(to, takenAt);
  }
  const folders = await foldersBetween(from, to);
  return items.filter((item) => {
    const folder = folders[item.id.slice(item.id.lastIndexOf("/") + 1)];
    // One that isn't there was moved or deleted since it was listed. The next sync sees where it went.
    return folder !== undefined && !excluded.has(folder);
  });
}
