/**
 * Takes a JPEG file apart without decoding it, so its pixels can be replaced and everything else
 * kept: EXIF, color profile, and what phones append after the picture (HDR gain map, motion clip).
 */

const XMP = Buffer.from("http://ns.adobe.com/xap/1.0/\0", "latin1");
const MPF = Buffer.from("MPF\0", "latin1");
const MAX_SEGMENT = 65533;

export interface Segment {
  marker: number;
  data: Buffer;
}

export interface Jpeg {
  /** The APPn and comment segments, in file order. */
  meta: Segment[];
  /** Everything else of the picture itself: tables, frame header and pixels, up to and with its end marker. */
  image: Buffer;
  /** Bytes after the picture. */
  tail: Buffer;
}

const isMeta = (marker: number) => (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;

export function parseJpeg(file: Buffer): Jpeg {
  if (file[0] !== 0xff || file[1] !== 0xd8) throw new Error("not a JPEG");
  const meta: Segment[] = [];
  const image: Buffer[] = [];
  let at = 2;
  for (;;) {
    if (at + 2 > file.length || file[at] !== 0xff) throw new Error("damaged JPEG");
    const marker = file[at + 1]!;
    if (marker === 0xff) {
      at++; // padding
      continue;
    }
    if (marker === 0xd9) {
      image.push(file.subarray(at, at + 2));
      return { meta, image: Buffer.concat(image), tail: file.subarray(at + 2) };
    }
    if (at + 4 > file.length) throw new Error("damaged JPEG");
    const end = at + 2 + file.readUInt16BE(at + 2);
    if (end > file.length) throw new Error("damaged JPEG");
    if (isMeta(marker)) meta.push({ marker, data: file.subarray(at + 4, end) });
    else image.push(file.subarray(at, end));
    at = end;
    if (marker !== 0xda) continue;
    // Pixels run until a marker that is neither an escaped 0xFF nor a restart.
    for (;;) {
      at = file.indexOf(0xff, at);
      if (at < 0 || at + 1 >= file.length) throw new Error("damaged JPEG");
      const next = file[at + 1]!;
      if (next !== 0 && !(next >= 0xd0 && next <= 0xd7)) break;
      at += 2;
    }
    image.push(file.subarray(end, at));
  }
}

const startsWith = (data: Buffer, prefix: Buffer) => data.subarray(0, prefix.length).equals(prefix);

/** The multi-picture index, which holds positions in the file. */
export const isPictureIndex = (s: Segment) => s.marker === 0xe2 && startsWith(s.data, MPF);
export const isXmp = (s: Segment) => s.marker === 0xe1 && startsWith(s.data, XMP);

/** The file's XMP, or null. */
export function xmpOf(jpeg: Jpeg): string | null {
  const seg = jpeg.meta.find(isXmp);
  return seg ? seg.data.subarray(XMP.length).toString("utf8") : null;
}

/** Adds an rdf:Description to the file's XMP, creating the XMP when there is none. */
export function addXmp(jpeg: Jpeg, description: string): Jpeg {
  const old = xmpOf(jpeg);
  let xmp: string;
  if (old === null) {
    xmp =
      `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
      `${description}</rdf:RDF></x:xmpmeta>`;
  } else {
    const end = old.lastIndexOf("</rdf:RDF>");
    if (end < 0) throw new Error("its XMP metadata can't be extended");
    xmp = old.slice(0, end) + description + old.slice(end);
  }
  const data = Buffer.concat([XMP, Buffer.from(xmp, "utf8")]);
  if (data.length > MAX_SEGMENT) throw new Error("its XMP metadata has no room left");
  const meta = [...jpeg.meta];
  const i = meta.findIndex(isXmp);
  if (i >= 0) meta[i] = { marker: 0xe1, data };
  else {
    // After EXIF and JFIF, which readers expect first.
    const after = meta.findLastIndex((s) => s.marker === 0xe0 || startsWith(s.data, Buffer.from("Exif\0")));
    meta.splice(after + 1, 0, { marker: 0xe1, data });
  }
  return { ...jpeg, meta };
}

/** Where the entries of a multi-picture index are, relative to its segment's data. */
function mpEntries(data: Buffer): { le: boolean; at: number; count: number } | null {
  const le = data.toString("latin1", 4, 6) === "II";
  const u16 = (o: number) => (le ? data.readUInt16LE(o) : data.readUInt16BE(o));
  const u32 = (o: number) => (le ? data.readUInt32LE(o) : data.readUInt32BE(o));
  const ifd = 4 + u32(8);
  for (let i = 0; i < u16(ifd); i++) {
    const tag = ifd + 2 + i * 12;
    if (u16(tag) === 0xb002) return { le, at: 4 + u32(tag + 8), count: u32(tag + 4) / 16 };
  }
  return null;
}

/** Where the multi-picture index's offsets count from: the byte after its "MPF\0", from the file's start. */
function mpfBase(jpeg: Jpeg): number {
  let at = 2;
  for (const s of jpeg.meta) {
    if (isPictureIndex(s)) return at + 8;
    at += 4 + s.data.length;
  }
  return 0;
}

/** The picture's length in the file: everything before the tail. */
export const pictureLength = (jpeg: Jpeg) =>
  2 + jpeg.meta.reduce((n, s) => n + 4 + s.data.length, 0) + jpeg.image.length;

/**
 * Puts a file back together. `was` is the file it was made from: the multi-picture index, which
 * says where the gain map is, is corrected for the picture's new length.
 */
export function buildJpeg(jpeg: Jpeg, was: Jpeg): Buffer {
  const length = pictureLength(jpeg);
  const moved = length - mpfBase(jpeg) - (pictureLength(was) - mpfBase(was));
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])];
  for (const segment of jpeg.meta) {
    let body = segment.data;
    if (isPictureIndex(segment)) {
      body = Buffer.from(body);
      const entries = mpEntries(body);
      if (entries) {
        const { le, at, count } = entries;
        const read = (o: number) => (le ? body.readUInt32LE(o) : body.readUInt32BE(o));
        const write = (v: number, o: number) => (le ? body.writeUInt32LE(v, o) : body.writeUInt32BE(v, o));
        write(length, at + 4);
        // The first picture's own offset is always 0.
        for (let i = 1; i < count; i++) write(read(at + i * 16 + 8) + moved, at + i * 16 + 8);
      }
    }
    const head = Buffer.alloc(4);
    head.writeUInt16BE(0xff00 | segment.marker, 0);
    head.writeUInt16BE(body.length + 2, 2);
    parts.push(head, body);
  }
  return Buffer.concat([...parts, jpeg.image, jpeg.tail]);
}

/** Whether every picture the index lists starts where it says. */
export function picturesInPlace(file: Buffer, jpeg: Jpeg): boolean {
  const index = jpeg.meta.find(isPictureIndex);
  const entries = index && mpEntries(index.data);
  if (!entries) return true;
  for (let i = 1; i < entries.count; i++) {
    const o = entries.at + i * 16 + 8;
    const at = mpfBase(jpeg) + (entries.le ? index.data.readUInt32LE(o) : index.data.readUInt32BE(o));
    if (at + 2 > file.length || file.readUInt16BE(at) !== 0xffd8) return false;
  }
  return true;
}
