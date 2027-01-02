/**
 * The originals folder: one folder per day of compressing, "2027-01-02", so that how long an original
 * has been kept doesn't depend on file times.
 */
import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { join, relative } from "node:path";
import sharp from "sharp";
import { parseJpeg } from "./jpeg";

const DAY = /^\d{4}-\d\d-\d\d$/;

/** The local calendar day, "2027-01-02". */
export function dayOf(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Calendar days from one day to another. */
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Decodes every pixel. */
async function isWhole(path: string): Promise<boolean> {
  try {
    const file = Buffer.from(await Bun.file(path).arrayBuffer());
    parseJpeg(file);
    await sharp(file, { failOn: "warning" }).stats();
    return true;
  } catch {
    return false;
  }
}

export interface Pruned {
  deleted: number;
  bytes: number;
  /** Originals kept because the photo in the library is damaged. */
  kept: string[];
}

/**
 * Deletes the originals of days at least `days` ago. `folders` are the compressed folders by their name
 * in here. An original stays when its photo in the library can't be read, or when its folder isn't
 * among `folders`. A photo no longer in the library was deleted or moved by someone, so its original goes
 * too — unless that is most of them, which looks like a library that went missing.
 */
export async function pruneOriginals(
  dir: string,
  folders: Map<string, string>,
  days: number,
  today: string,
): Promise<Pruned> {
  const out: Pruned = { deleted: 0, bytes: 0, kept: [] };
  if (!existsSync(dir)) return out;
  const batches = (await readdir(dir)).filter((d) => DAY.test(d) && daysBetween(d, today) >= days).sort();
  for (const batch of batches) {
    for (const [name, folder] of folders) {
      const root = join(dir, batch, name);
      if (!existsSync(root)) continue;
      const files = (await readdir(root, { recursive: true, withFileTypes: true }))
        .filter((e) => e.isFile())
        .map((e) => join(e.parentPath, e.name));
      const inLibrary = (f: string) => join(folder, relative(root, f));
      const gone = files.filter((f) => !existsSync(inLibrary(f))).length;
      if (gone > 10 && gone > files.length / 2)
        throw new Error(`${gone} of the ${files.length} photos from ${batch} are not in ${folder}; originals kept`);
      for (const f of files) {
        if (existsSync(inLibrary(f)) && !(await isWhole(inLibrary(f)))) {
          out.kept.push(f);
          continue;
        }
        out.bytes += Bun.file(f).size;
        await rm(f);
        out.deleted++;
      }
    }
    await removeEmpty(join(dir, batch));
  }
  return out;
}

/** Removes a folder and the ones in it as far as they hold no files. */
async function removeEmpty(dir: string): Promise<boolean> {
  let empty = true;
  for (const e of await readdir(dir, { withFileTypes: true }))
    if (!e.isDirectory() || !(await removeEmpty(join(dir, e.name)))) empty = false;
  if (empty) await rm(dir, { recursive: true });
  return empty;
}
