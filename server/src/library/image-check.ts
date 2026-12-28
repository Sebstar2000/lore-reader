// SPDX-License-Identifier: AGPL-3.0-only
// Checks an untrusted raster image before a decoder sees it (LIB-11, SRV-75). The decoders size their
// buffers from the file's own headers, so a file whose headers disagree with its data (two PNG headers,
// pixel data that inflates far past the declared size, a GIF frame outside its canvas, a JPEG with
// thousands of scans) can cost gigabytes or minutes. This reads structure only and never decodes.
import { constants, inflateSync } from "node:zlib";

/** A progressive JPEG has about ten scans; each scan is a pass over the whole image. */
const MAX_JPEG_SCANS = 64;

const MALFORMED = "the image could not be decoded (its headers are inconsistent)";
const TOO_LARGE = "the image is larger than the limit";

/** Why the image must not be decoded, or undefined when it is safe to try. */
export function imageProblem(bytes: Buffer, maxPixels: number): string | undefined {
  if (bytes.length >= 8 && bytes.readUInt32BE(0) === 0x89504e47) return pngProblem(bytes, maxPixels);
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return jpegProblem(bytes);
  if (bytes.length >= 6 && bytes.toString("latin1", 0, 3) === "GIF") return gifProblem(bytes, maxPixels);
  return undefined;
}

const PNG_CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function pngProblem(b: Buffer, maxPixels: number): string | undefined {
  let width = 0;
  let height = 0;
  let bits = 0;
  const data: Buffer[] = [];
  for (let p = 8, first = true; p + 12 <= b.length; first = false) {
    const length = b.readUInt32BE(p);
    const type = b.toString("latin1", p + 4, p + 8);
    if (p + 12 + length > b.length) return MALFORMED;
    if (first !== (type === "IHDR")) return MALFORMED;
    if (first) {
      if (length !== 13) return MALFORMED;
      width = b.readUInt32BE(p + 8);
      height = b.readUInt32BE(p + 12);
      const channels = PNG_CHANNELS[b[p + 17]!];
      if (width === 0 || height === 0 || channels === undefined) return MALFORMED;
      if (width * height > maxPixels) return TOO_LARGE;
      bits = b[p + 16]! * channels;
    }
    if (type === "IDAT") data.push(b.subarray(p + 8, p + 8 + length));
    if (type === "IEND") break;
    p += 12 + length;
  }
  if (width === 0) return MALFORMED;
  // Rows with their filter bytes, doubled to leave room for interlaced passes and padding.
  const expected = 2 * (Math.ceil((width * bits) / 8) + 2) * (height + 8);
  try {
    inflateSync(Buffer.concat(data), { maxOutputLength: expected, finishFlush: constants.Z_SYNC_FLUSH });
  } catch {
    return MALFORMED;
  }
  return undefined;
}

/** A 0xFF in JPEG pixel data is always followed by 0x00, so FF DA is a scan header (or metadata). */
function jpegProblem(b: Buffer): string | undefined {
  let scans = 0;
  for (let p = b.indexOf("ffda", 0, "hex"); p >= 0; p = b.indexOf("ffda", p + 2, "hex"))
    if (++scans > MAX_JPEG_SCANS) return MALFORMED;
  return undefined;
}

function gifProblem(b: Buffer, maxPixels: number): string | undefined {
  if (b.length < 13) return MALFORMED;
  const width = b.readUInt16LE(6);
  const height = b.readUInt16LE(8);
  if (width * height > maxPixels) return TOO_LARGE;
  let p = 13 + (b[10]! & 0x80 ? 3 * 2 ** ((b[10]! & 7) + 1) : 0);
  // The first frame: skip extensions up to the first image descriptor.
  while (b[p] === 0x21) {
    p += 2;
    while (p < b.length && b[p] !== 0) p += b[p]! + 1;
    p++;
  }
  if (b[p] !== 0x2c || p + 10 > b.length) return MALFORMED;
  const inside =
    b.readUInt16LE(p + 1) + b.readUInt16LE(p + 5) <= width && b.readUInt16LE(p + 3) + b.readUInt16LE(p + 7) <= height;
  return inside ? undefined : MALFORMED;
}
