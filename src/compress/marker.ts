/**
 * The note left in a compressed file's XMP, so it is never compressed twice. The first batch
 * (version 1, November 2026) was made by a script that is not in this repository.
 */
export interface Marker {
  originalBytes: number;
  originalSha256: string;
  quality: number;
  method: string;
  /** What happened to a motion photo's clip. */
  motionVideo: "none" | "original-retained";
}

const VERSION = 2;

export const isCompressed = (head: Buffer) => head.includes('photomap:Compressed="True"');

/** The size a compressed file had before, from its first bytes. */
export function originalBytes(head: Buffer): number | null {
  const m = /photomap:OriginalBytes="(\d+)"/.exec(head.toString("latin1"));
  return m ? Number(m[1]) : null;
}

export const describe = (m: Marker) =>
  `<rdf:Description rdf:about="" xmlns:photomap="urn:photomap:compression:1.0" photomap:Compressed="True" ` +
  `photomap:CompressionVersion="${VERSION}" photomap:CompressionDate="${new Date().toISOString()}" ` +
  `photomap:OriginalBytes="${m.originalBytes}" photomap:OriginalSHA256="${m.originalSha256}" ` +
  `photomap:JPEGQuality="${m.quality}" photomap:CompressionMethod="${m.method}" ` +
  `photomap:MotionVideo="${m.motionVideo}"/>`;

/** The XMP as it was before the marker was added. */
export const withoutMarker = (xmp: string) =>
  xmp.replace(/<rdf:Description rdf:about="" xmlns:photomap="urn:photomap:compression:1\.0" [^>]*\/>/, "");
