#!/usr/bin/env bun
/**
 * bun run compress <folder…> [-v]
 *   Dry run: which photos have not been compressed yet.
 * bun run compress <folder…> --apply --originals <folder> [--limit <n>] [--delete-after <days>] [--every <days>]
 *   Re-encodes them at full resolution to about half the size, after copying each original into
 *   the originals folder, under today's date.
 *     --delete-after <days>  first delete the originals kept at least that long, as long as the
 *                            compressed photo is whole. Without it they stay until you remove them.
 *     --every <days>         do nothing if the last complete run was less than that long ago. For a
 *                            daily timer: a run cut short by a reboot is finished the next day.
 *
 * Compressed photos are marked in their metadata and skipped from then on, so it can run on a
 * schedule, be stopped at any moment, and be run again. Only JPEGs of 1 MB or more.
 */
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { DATA_DIR, skipDir } from "../config";
import { db, getMeta, setMeta } from "../db";
import { normalizeFolder } from "../scan/roots";
import { isCompressed, originalBytes } from "./marker";
import { dayOf, daysBetween, pruneOriginals } from "./originals";
import { compressPhoto, verifyPhoto } from "./photo";
import { removeStaged, replaceFile, updateIndex } from "./replace";

const MIN_BYTES = 1_000_000;
const WORKERS = 2;
/** The marker is within the metadata at the start of the file. */
const HEAD_BYTES = 256 * 1024;
/** Something is wrong with more than single files: a full disk, a folder gone read-only. */
const MAX_FAILURES = 5;

function fail(msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(1);
}

const { values: opts, positionals } = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        apply: { type: "boolean", default: false },
        originals: { type: "string" },
        limit: { type: "string" },
        "delete-after": { type: "string" },
        every: { type: "string" },
        verbose: { type: "boolean", short: "v", default: false },
      },
    });
  } catch (err) {
    fail((err as Error).message);
  }
})();
if (!positionals.length) fail("name the folder(s) to compress");
let folders: string[];
try {
  folders = positionals.map(normalizeFolder);
} catch (err) {
  fail((err as Error).message);
}
for (const f of folders) if (!existsSync(f)) fail(`${f} is not there`);
if (new Set(folders.map((f) => basename(f))).size !== folders.length) fail("two folders have the same name");
function count(name: "limit" | "delete-after" | "every"): number | null {
  const value = opts[name];
  if (value === undefined) return null;
  if (!/^[1-9]\d*$/.test(value)) fail(`--${name} needs a whole number`);
  return Number(value);
}
const limit = count("limit") ?? Infinity;
const deleteAfter = count("delete-after");
const every = count("every");
if (opts.apply && !opts.originals) fail("--apply needs --originals <folder>, where the originals are kept");
const originals = opts.originals ? resolve(opts.originals) : "";
// A scanned originals folder would show every photo twice, and compress the originals too.
for (const f of folders)
  if (originals && `${originals}${sep}`.startsWith(f + sep))
    fail("the originals folder can't be inside a folder to compress");

// Held until the process ends, however it ends.
const lock = new Database(join(DATA_DIR, "compress.lock"), { create: true });
try {
  lock.run("BEGIN EXCLUSIVE");
} catch {
  fail("another compression is running");
}
db.run("PRAGMA busy_timeout = 10000");

const today = dayOf(new Date());
const LAST_RUN = "compress:last";
const last = getMeta(LAST_RUN);
if (opts.apply && every !== null && last && daysBetween(last, today) < every) {
  console.log(`Last run on ${last}, less than ${every} days ago: nothing to do.`);
  process.exit(0);
}

interface Item {
  path: string;
  size: number;
  /** Where its original goes. */
  keepIn: string;
}
const pending: Item[] = [];
let done = 0;
let small = 0;

async function head(path: string, size: number): Promise<Buffer> {
  const f = await open(path, "r");
  try {
    const { buffer, bytesRead } = await f.read(Buffer.alloc(Math.min(size, HEAD_BYTES)), 0, undefined, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await f.close();
  }
}

async function walk(root: string, dir: string) {
  if (opts.apply) await removeStaged(dir);
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, ent.name);
    if (ent.isDirectory()) {
      if (!skipDir(ent.name)) await walk(root, path);
      continue;
    }
    if (!ent.isFile() || ent.name.startsWith("._") || !/^\.jpe?g$/i.test(extname(ent.name))) continue;
    const { size } = await stat(path);
    const start = await head(path, size);
    if (isCompressed(start)) {
      done++;
      const was = originalBytes(start);
      if (opts.apply && was !== null && was !== size) updateIndex(path, was, size);
    } else if (size < MIN_BYTES) small++;
    else pending.push({ path, size, keepIn: join(originals, today, basename(root), relative(root, dir)) });
  }
}
for (const f of folders) await walk(f, f);
pending.sort((a, b) => a.path.localeCompare(b.path));

const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
const total = pending.reduce((n, p) => n + p.size, 0);
console.log(
  `${done} already compressed, ${small} under ${mb(MIN_BYTES)} left alone, ${pending.length} to compress (${mb(total)}).`,
);
if (!opts.apply) {
  if (opts.verbose) for (const p of pending) console.log(`  ${p.path}  ${mb(p.size)}`);
  console.log("Dry run — nothing changed. Add --apply --originals <folder> to compress.");
  process.exit(0);
}

let pruneFailed = false;
if (deleteAfter !== null) {
  try {
    const gone = await pruneOriginals(originals, new Map(folders.map((f) => [basename(f), f])), deleteAfter, today);
    if (gone.deleted)
      console.log(`Deleted ${gone.deleted} original(s) kept for ${deleteAfter} days (${mb(gone.bytes)}).`);
    for (const f of gone.kept) console.error(`  ✗ ${f}: kept, its photo in the library can't be read`);
    pruneFailed = gone.kept.length > 0;
  } catch (err) {
    pruneFailed = true;
    console.error(`  ✗ ${(err as Error).message}`);
  }
}

let [saved, compressed, skipped, failed, inARow] = [0, 0, 0, 0, 0];
const queue = pending.slice(0, limit);
async function worker() {
  for (let item = queue.shift(); item && inARow < MAX_FAILURES; item = queue.shift()) {
    const { path, size, keepIn } = item;
    try {
      const original = Buffer.from(await Bun.file(path).arrayBuffer());
      const result = await compressPhoto(original);
      if ("skip" in result) {
        skipped++;
        if (opts.verbose) console.log(`  – ${path}: ${result.skip}`);
      } else {
        await replaceFile(path, original, result.data, keepIn, (next) => verifyPhoto(original, next));
        compressed++;
        saved += size - result.data.length;
        if (opts.verbose)
          console.log(`  ✓ ${path}: ${mb(size)} → ${mb(result.data.length)}, quality ${result.quality}`);
      }
      inARow = 0;
    } catch (err) {
      failed++;
      inARow++;
      console.error(`  ✗ ${path}: ${(err as Error).message}`);
    }
  }
}
await Promise.all(Array.from({ length: WORKERS }, worker));

console.log(
  `Compressed ${compressed} photo(s), saving ${mb(saved)}; ${skipped} left alone` +
    `${failed ? `, ${failed} failed and were not changed` : ""}.`,
);
if (compressed)
  console.log(`The originals are in ${join(originals, today)}; the space is freed once they are deleted.`);
if (inARow >= MAX_FAILURES) console.error("Stopped after repeated failures.");
else if (limit === Infinity) setMeta(LAST_RUN, today);
process.exit(failed || pruneFailed ? 1 : 0);
