import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { mkdir, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { db } from "../db";
import { initPeople } from "../people/store";
import { parseJpeg, picturesInPlace, xmpOf } from "./jpeg";
import { isCompressed, originalBytes } from "./marker";
import { compressPhoto, sha256, verifyPhoto } from "./photo";
import { dayOf, daysBetween, pruneOriginals } from "./originals";
import { removeStaged, replaceFile, updateIndex } from "./replace";

const dir = mkdtempSync(join(tmpdir(), "photomap-compress-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const segment = (marker: number, data: Buffer) => {
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xff00 | marker, 0);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};

/** A noisy but photo-like picture, so there is something to compress. */
async function picture(width: number, height: number, quality: number): Promise<Buffer> {
  const px = Buffer.alloc(width * height * 3);
  let seed = 7;
  for (let i = 0; i < px.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const x = (i / 3) % width;
    px[i] = 90 + 70 * Math.sin(x / 40 + (i % 3)) + 40 * Math.cos(i / 3 / width / 25) + ((seed >> 16) % 16);
  }
  return sharp(px, { raw: { width, height, channels: 3 } })
    .jpeg({ quality })
    .toBuffer();
}

const XMP =
  `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
  `<rdf:Description rdf:about="" xmlns:GCamera="http://ns.google.com/photos/1.0/camera/" GCamera:MotionPhoto="1"/>` +
  `</rdf:RDF></x:xmpmeta>\n`;

/** Laid out like a Pixel's: EXIF, XMP and a picture index up front, then the gain map and the clip. */
async function pixelPhoto(withXmp = true, clipBytes = 5000): Promise<Buffer> {
  const plain = parseJpeg(await picture(640, 480, 95));
  const gainMap = await picture(64, 48, 80);
  const clip = Buffer.concat([Buffer.from([0, 0, 0, 28]), Buffer.from("ftypisom"), Buffer.alloc(clipBytes, 0xff)]);
  const meta = [
    segment(0xe1, Buffer.from("Exif\0\0II*\0\x08\0\0\0\0\0camera notes", "latin1")),
    ...(withXmp ? [segment(0xe1, Buffer.from(`http://ns.adobe.com/xap/1.0/\0${XMP}`, "latin1"))] : []),
    segment(0xe2, Buffer.from("ICC_PROFILE\0\x01\x01not a real profile", "latin1")),
    segment(0xfe, Buffer.from("a comment")),
  ];
  const index = Buffer.alloc(4 + 8 + 2 + 12 + 4 + 32);
  index.write("MPF\0II*\0", 0, "latin1");
  index.writeUInt32LE(8, 8);
  index.writeUInt16LE(1, 12);
  index.writeUInt16LE(0xb002, 14);
  index.writeUInt16LE(7, 16);
  index.writeUInt32LE(32, 18);
  index.writeUInt32LE(26, 22);
  const before = 2 + Buffer.concat(meta).length;
  const length = before + 4 + index.length + plain.image.length;
  index.writeUInt32LE(length, 30 + 4);
  index.writeUInt32LE(gainMap.length, 30 + 16 + 4);
  index.writeUInt32LE(length - (before + 8), 30 + 16 + 8);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...meta, segment(0xe2, index), plain.image, gainMap, clip]);
}

async function compressed(file: Buffer) {
  const r = await compressPhoto(file);
  if ("skip" in r) throw new Error(r.skip);
  return r;
}

test("halves the picture at full resolution and keeps everything else byte for byte", async () => {
  const file = await pixelPhoto();
  expect(picturesInPlace(file, parseJpeg(file))).toBe(true);
  const { data, quality } = await compressed(file);
  const [a, b] = [parseJpeg(file), parseJpeg(data)];
  expect(quality).toBeGreaterThanOrEqual(70);
  expect(b.image.length).toBeLessThan(a.image.length * 0.8);
  expect(b.tail.equals(a.tail)).toBe(true);
  expect(picturesInPlace(data, b)).toBe(true);
  expect(b.meta.map((s) => s.marker)).toEqual(a.meta.map((s) => s.marker));
  for (const i of [0, 2, 3]) expect(b.meta[i]!.data.equals(a.meta[i]!.data)).toBe(true);
  expect(xmpOf(b)).toContain('GCamera:MotionPhoto="1"');
  const { width, height } = await sharp(data).metadata();
  expect([width, height]).toEqual([640, 480]);
  await verifyPhoto(file, data);
});

test("marks the file, also one that had no XMP", async () => {
  const file = await pixelPhoto(false);
  const { data } = await compressed(file);
  expect(isCompressed(file)).toBe(false);
  expect(isCompressed(data)).toBe(true);
  expect(originalBytes(data)).toBe(file.length);
  expect(xmpOf(parseJpeg(data))).toContain(sha256(file));
  await verifyPhoto(file, data);
});

test("leaves a photo alone when there is little to gain", async () => {
  expect(await compressPhoto(await picture(800, 600, 55))).toHaveProperty("skip");
});

test("the check refuses a damaged version, lost metadata and a different picture", async () => {
  const file = await pixelPhoto();
  const { data } = await compressed(file);
  await expect(verifyPhoto(file, data.subarray(0, data.length - 1))).rejects.toThrow();
  await expect(verifyPhoto(file, data.subarray(0, data.length >> 2))).rejects.toThrow();
  const exif = Buffer.from(data);
  exif[exif.indexOf("camera notes")] = 0x78;
  await expect(verifyPhoto(file, exif)).rejects.toThrow("metadata");
  const xmp = Buffer.from(data);
  xmp.write("2", xmp.indexOf('MotionPhoto="1"') + 13);
  await expect(verifyPhoto(file, xmp)).rejects.toThrow("XMP");
  const other = Buffer.from(data);
  other.fill(0x55, other.length >> 2, (other.length >> 2) + 2000);
  await expect(verifyPhoto(file, other)).rejects.toThrow();
});

test("swaps the file, keeps the original, its time and the index's faces", async () => {
  const [folder, originals] = [join(dir, "swap"), join(dir, "swap-originals")];
  await mkdir(folder);
  const path = join(folder, "a.jpg");
  const [old, next] = [Buffer.from("the original"), Buffer.from("smaller")];
  await Bun.write(path, old);
  await utimes(path, 1_600_000_000.123, 1_600_000_000.123);
  const mtime = Math.round((await stat(path)).mtimeMs);
  initPeople();
  db.run("INSERT INTO roots (id, path, added_at) VALUES (901, ?, 0)", [folder]);
  db.run(
    `INSERT INTO photos (id, root_id, path, rel_dir, name, ext, kind, size, mtime, scan_gen, indexed_at)
     VALUES (901, 901, ?, '', 'a.jpg', 'jpg', 'photo', ?, ?, 1, 0)`,
    [path, old.length, mtime],
  );
  db.run("INSERT INTO face_scans (photo_id, mtime, size) VALUES (901, ?, ?)", [mtime, old.length]);

  await replaceFile(path, old, next, originals, async (b) => expect(b.equals(next)).toBe(true));
  expect(await Bun.file(path).text()).toBe("smaller");
  expect(await Bun.file(join(originals, "a.jpg")).text()).toBe("the original");
  expect(Math.round((await stat(path)).mtimeMs)).toBe(mtime);
  expect(Math.round((await stat(join(originals, "a.jpg"))).mtimeMs)).toBe(mtime);
  const sizes = () =>
    db
      .query("SELECT p.size, s.size scanned FROM photos p JOIN face_scans s ON s.photo_id = p.id WHERE p.id = 901")
      .get();
  expect(sizes()).toEqual({ size: next.length, scanned: next.length });
  // Stopped between the rename and the index: the next run catches up.
  db.run("UPDATE photos SET size = ?", [old.length]);
  db.run("UPDATE face_scans SET size = ?", [old.length]);
  updateIndex(path, old.length, next.length);
  expect(sizes()).toEqual({ size: next.length, scanned: next.length });
});

test("a refused or interrupted swap leaves the file as it was", async () => {
  const [folder, originals] = [join(dir, "refused"), join(dir, "refused-originals")];
  await mkdir(folder);
  const path = join(folder, "a.jpg");
  const old = Buffer.from("the original");
  await Bun.write(path, old);
  const swap = (verify: () => Promise<void>) => replaceFile(path, old, Buffer.from("bad"), originals, verify);
  await expect(swap(() => Promise.reject(new Error("no")))).rejects.toThrow("no");
  expect(readdirSync(folder)).toEqual(["a.jpg"]);
  expect(await Bun.file(path).text()).toBe("the original");
  // Edited by something else while it was being compressed.
  await expect(swap(async () => void (await Bun.write(path, "edited meanwhile")))).rejects.toThrow();
  expect(await Bun.file(path).text()).toBe("edited meanwhile");
  await Bun.write(join(folder, "._b.jpg.photomap-compress"), "half");
  expect(await removeStaged(folder)).toBe(1);
  expect(readdirSync(folder)).toEqual(["a.jpg"]);
});

test("deletes old originals, but only behind a whole photo", async () => {
  const [folder, originals] = [join(dir, "prune"), join(dir, "prune-originals")];
  const photo = await picture(64, 48, 80);
  await Bun.write(join(folder, "whole.jpg"), photo);
  await Bun.write(join(folder, "sub", "whole.jpg"), photo);
  await Bun.write(join(folder, "damaged.jpg"), photo.subarray(0, photo.length >> 1));
  const keep = (day: string, name: string) => Bun.write(join(originals, day, "prune", name), "original");
  for (const n of ["whole.jpg", "sub/whole.jpg", "damaged.jpg", "deleted-by-me.jpg"]) await keep("2027-01-02", n);
  await keep("2027-01-03", "whole.jpg");
  await Bun.write(join(originals, "2020-01-01", "another folder", "x.jpg"), "not ours");
  await Bun.write(join(originals, "notes", "x.txt"), "not ours");
  const files = () => [...new Bun.Glob("**/*").scanSync(originals)].sort();
  const folders = new Map([["prune", folder]]);

  expect((await pruneOriginals(originals, folders, 30, "2027-01-31")).deleted).toBe(0);
  const gone = await pruneOriginals(originals, folders, 30, "2027-02-01");
  expect(gone.deleted).toBe(3);
  expect(gone.kept).toEqual([join(originals, "2027-01-02", "prune", "damaged.jpg")]);
  expect(files()).toEqual([
    "2020-01-01/another folder/x.jpg",
    "2027-01-02/prune/damaged.jpg",
    "2027-01-03/prune/whole.jpg",
    "notes/x.txt",
  ]);
  // A library that went missing takes no originals with it.
  for (let i = 0; i < 12; i++) await keep("2027-01-04", `lost${i}.jpg`);
  await expect(pruneOriginals(originals, folders, 28, "2027-02-01")).rejects.toThrow("originals kept");
  expect(files().filter((f) => f.includes("lost")).length).toBe(12);
  expect(daysBetween("2026-12-31", "2027-01-30")).toBe(30);
});

test("killed at any moment, every photo is whole and the next run finishes the job", async () => {
  const [folder, originals, data] = ["kill", "kill-originals", "kill-data"].map((n) => join(dir, n)) as [
    string,
    string,
    string,
  ];
  await mkdir(folder);
  const photo = await pixelPhoto(true, 1_000_000);
  const names = Array.from({ length: 12 }, (_, i) => `p${i}.jpg`);
  for (const n of names) await Bun.write(join(folder, n), photo);
  const run = (...more: string[]) =>
    Bun.spawn(
      [process.execPath, join(import.meta.dir, "cli.ts"), folder, "--apply", "--originals", originals, ...more],
      {
        env: { ...process.env, PHOTOMAP_DATA: data },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
  let interrupted = 0;
  for (let i = 0; i < 8; i++) {
    await removeStaged(folder);
    const proc = run();
    // Once it has written something, at a different point of the work each time.
    while (proc.exitCode === null && !readdirSync(folder).some((n) => n.startsWith("._"))) await Bun.sleep(1);
    await Bun.sleep(i * 9);
    proc.kill("SIGKILL");
    await proc.exited;
    if (proc.signalCode === "SIGKILL") interrupted++;
    for (const n of names) {
      const now = Buffer.from(await Bun.file(join(folder, n)).arrayBuffer());
      if (now.equals(photo)) continue;
      await verifyPhoto(photo, now);
      expect(
        Buffer.from(await Bun.file(join(originals, dayOf(new Date()), "kill", n)).arrayBuffer()).equals(photo),
      ).toBe(true);
    }
  }
  expect(interrupted).toBeGreaterThan(3);
  const last = run();
  expect(await last.exited).toBe(0);
  // Only the complete run counts as one for --every.
  const again = run("--every", "30");
  expect(await new Response(again.stdout).text()).toContain("nothing to do");
  for (const dir of [folder, join(originals, dayOf(new Date()), "kill")])
    expect(
      readdirSync(dir)
        .filter((n) => !n.startsWith("._"))
        .sort(),
    ).toEqual([...names].sort());
  expect(readdirSync(folder).length).toBe(names.length);
  for (const n of names) expect(isCompressed(Buffer.from(await Bun.file(join(folder, n)).arrayBuffer()))).toBe(true);
}, 60_000);
