/**
 * Re-encodes a JPEG's picture with MozJPEG at full resolution, aiming at half its size. The quality
 * is chosen per photo, and never goes below MIN_QUALITY even when that leaves the file larger.
 * Metadata, the HDR gain map and a motion photo's clip are carried over untouched.
 */
import sharp from "sharp";
import {
  addXmp,
  buildJpeg,
  isPictureIndex,
  isXmp,
  parseJpeg,
  pictureLength,
  picturesInPlace,
  xmpOf,
  type Jpeg,
} from "./jpeg";
import { describe, withoutMarker } from "./marker";

const METHOD = "mozjpeg-half-picture-v2";
const TARGET = 0.5;
const MIN_QUALITY = 70;
const MAX_QUALITY = 95;
/** Smaller gains aren't worth another lossy pass: the photo is already well compressed. */
const MIN_SAVING = 0.2;

export type Compressed = { data: Buffer; quality: number } | { skip: string };

export const sha256 = (data: Buffer) => new Bun.CryptoHasher("sha256").update(data).digest("hex");

// ignoreIcc: the numbers in the file, not converted to sRGB; the color profile is kept with them.
const decode = (file: Buffer) => sharp(file, { ignoreIcc: true, failOn: "warning" });

export async function compressPhoto(file: Buffer): Promise<Compressed> {
  const jpeg = parseJpeg(file);
  const info = await sharp(file).metadata();
  if (info.channels !== 3 || info.space === "cmyk") return { skip: "not a regular color photo" };
  const { data: pixels, info: raw } = await decode(file).raw().toBuffer({ resolveWithObject: true });
  const chromaSubsampling = info.chromaSubsampling === "4:4:4" ? "4:4:4" : "4:2:0";
  const encode = async (quality: number) =>
    parseJpeg(
      await sharp(pixels, { raw: { width: raw.width, height: raw.height, channels: 3 } })
        .jpeg({ quality, mozjpeg: true, chromaSubsampling })
        .toBuffer(),
    ).image;

  const target = jpeg.image.length * TARGET;
  let quality = MIN_QUALITY;
  let image = await encode(quality);
  if (image.length > jpeg.image.length * (1 - MIN_SAVING)) return { skip: "already well compressed" };
  // The best quality that fits the target.
  for (let lo = MIN_QUALITY + 1, hi = MAX_QUALITY; image.length <= target && lo <= hi;) {
    const q = (lo + hi) >> 1;
    const attempt = await encode(q);
    if (attempt.length <= target) {
      [quality, image] = [q, attempt];
      lo = q + 1;
    } else hi = q - 1;
  }

  const marked = addXmp(
    { ...jpeg, image },
    describe({
      originalBytes: file.length,
      originalSha256: sha256(file),
      quality,
      method: METHOD,
      motionVideo: hasClip(jpeg) ? "original-retained" : "none",
    }),
  );
  return { data: buildJpeg(marked, jpeg), quality };
}

const hasClip = (jpeg: Jpeg) => jpeg.tail.includes("ftyp", 0, "latin1");

/** Throws unless `next` is a complete, readable version of `original` with nothing but its pixels re-encoded. */
export async function verifyPhoto(original: Buffer, next: Buffer): Promise<void> {
  const [a, b] = [parseJpeg(original), parseJpeg(next)];
  if (!a.tail.equals(b.tail)) throw new Error("check failed: the HDR or motion data changed");
  const xmp = xmpOf(b);
  if (!xmp?.includes(sha256(original))) throw new Error("check failed: the marker is missing");
  const was = xmpOf(a);
  if (was !== null && withoutMarker(xmp) !== was) throw new Error("check failed: the XMP metadata changed");
  // Byte for byte: EXIF with the camera's own notes, color profile, extended XMP, comments.
  const kept = (j: Jpeg) => j.meta.filter((s) => !isXmp(s) && !isPictureIndex(s));
  const [ka, kb] = [kept(a), kept(b)];
  if (ka.length !== kb.length || ka.some((s, i) => s.marker !== kb[i]!.marker || !s.data.equals(kb[i]!.data)))
    throw new Error("check failed: the metadata changed");
  if (a.meta.some(isPictureIndex) !== b.meta.some(isPictureIndex))
    throw new Error("check failed: the picture index is gone");
  if (picturesInPlace(original, a) && !picturesInPlace(next, b)) throw new Error("check failed: the HDR data moved");
  if (pictureLength(b) + b.tail.length !== next.length) throw new Error("check failed: wrong length");

  // Every pixel is decoded, and compared at a size where only real damage shows.
  const small = async (f: Buffer) => {
    const full = await decode(f).raw().toBuffer({ resolveWithObject: true });
    const { width, height, channels } = full.info;
    const data = await sharp(full.data, { raw: { width, height, channels } })
      .resize(256, 256, { fit: "fill" })
      .raw()
      .toBuffer();
    return { width, height, data };
  };
  const [pa, pb] = [await small(original), await small(next)];
  if (pa.width !== pb.width || pa.height !== pb.height) throw new Error("check failed: the size in pixels changed");
  let sum = 0;
  for (let i = 0; i < pa.data.length; i++) sum += Math.abs(pa.data[i]! - pb.data[i]!);
  if (pa.data.length !== pb.data.length || sum / pa.data.length > 2)
    throw new Error("check failed: it looks different");
}
