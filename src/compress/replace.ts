/**
 * Swaps a file for a smaller version of itself without ever risking it, whatever moment the process or
 * the machine stops at. The file itself is never written to: the new version is written beside it,
 * flushed to disk and checked, the original is copied to the originals folder and checked, and only
 * then does one atomic rename put the new version in place. For any kind of file.
 */
import { existsSync, renameSync } from "node:fs";
import { copyFile, mkdir, open, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { db } from "../db";
import { hasPeople } from "../people/store";
import { freeName } from "../trash";
import { sha256 } from "./photo";

// "._" names are skipped by the scanner.
const STAGED = /^\._.*\.photomap-compress$/;

async function flush(path: string) {
  const f = await open(path, "r");
  try {
    await f.sync();
  } finally {
    await f.close();
  }
}

const read = async (path: string) => Buffer.from(await Bun.file(path).arrayBuffer());

/** Copies the original into `dir` and returns once it is safely on disk. */
async function keepOriginal(path: string, original: Buffer, dir: string) {
  await mkdir(dir, { recursive: true });
  const plain = join(dir, basename(path));
  // An interrupted run may have got this far already.
  if (existsSync(plain) && (await read(plain)).equals(original)) return;
  const partial = join(dir, `._${basename(path)}.photomap-compress`);
  await copyFile(path, partial);
  const st = await stat(path);
  await utimes(partial, st.atimeMs / 1000, st.mtimeMs / 1000);
  await flush(partial);
  if (sha256(await read(partial)) !== sha256(original)) throw new Error("the original could not be copied safely");
  await rename(partial, freeName(dir, basename(path)));
  await flush(dir);
}

/**
 * Tells the index about a new size, so the next scan doesn't take the file for a changed one and
 * look for faces again. Also run on files already compressed, for a stop right after the rename.
 */
export function updateIndex(path: string, oldSize: number, newSize: number): void {
  if (hasPeople())
    db.query(
      `UPDATE face_scans SET size = ?1 WHERE size = ?3 AND photo_id = (SELECT id FROM photos WHERE path = ?2 AND size = ?3)`,
    ).run(newSize, path, oldSize);
  db.query(`UPDATE photos SET size = ?1 WHERE path = ?2 AND size = ?3`).run(newSize, path, oldSize);
}

/** `verify` gets the new version as read back from the disk, and throws to refuse it. */
export async function replaceFile(
  path: string,
  original: Buffer,
  next: Buffer,
  originalsDir: string,
  verify: (next: Buffer) => Promise<void>,
): Promise<void> {
  const before = await stat(path);
  const staged = join(dirname(path), `._${basename(path)}.photomap-compress`);
  try {
    const f = await open(staged, "w", before.mode);
    try {
      await f.writeFile(next);
      await f.sync();
    } finally {
      await f.close();
    }
    await utimes(staged, before.atimeMs / 1000, before.mtimeMs / 1000);
    await verify(await read(staged));
    await keepOriginal(path, original, originalsDir);

    const now = await stat(path);
    if (now.ino !== before.ino || now.size !== original.length || now.mtimeMs !== before.mtimeMs)
      throw new Error("it was changed by something else meanwhile; left alone");
    db.transaction(() => {
      updateIndex(path, original.length, next.length);
      renameSync(staged, path);
    }).immediate();
    await flush(dirname(path));
  } finally {
    await rm(staged, { force: true });
  }
}

/** Removes what an interrupted run left half-written in a folder. */
export async function removeStaged(dir: string): Promise<number> {
  const names = (await readdir(dir)).filter((n) => STAGED.test(n));
  for (const n of names) await rm(join(dir, n));
  return names.length;
}
