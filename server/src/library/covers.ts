// SPDX-License-Identifier: AGPL-3.0-only
// Covers (LIB-32): the source's declared cover, else an uploaded image, else a generated typographic
// cover with no AI. Stored covers are decoded, scaled down (never up) to standard sizes and re-encoded as
// JPEG, which also drops any metadata. The generated cover is an SVG drawn from the title and authors on
// request, so it follows metadata edits and needs no file.
import { createHash } from "node:crypto";
import jpeg from "jpeg-js";
import { GifReader } from "omggif";
import { PNG } from "pngjs";
import type { CoverSize } from "./types.ts";

/** Standard cover widths in pixels. */
export const COVER_WIDTHS: Record<CoverSize, number> = { small: 160, medium: 400, large: 800 };

export interface CoverImage {
  size: CoverSize;
  mediaType: "image/jpeg";
  width: number;
  height: number;
  data: Buffer;
}

export type CoverResult = { ok: true; id: string; images: CoverImage[] } | { ok: false; reason: string };

interface Rgba {
  width: number;
  height: number;
  data: Uint8Array;
}

function decode(bytes: Buffer, maxPixels: number): Rgba | string {
  try {
    if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47) {
      if (bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > maxPixels) return "the image is larger than the limit";
      const png = PNG.sync.read(bytes);
      return { width: png.width, height: png.height, data: png.data };
    }
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      const img = jpeg.decode(bytes, {
        useTArray: true,
        formatAsRGBA: true,
        maxResolutionInMP: maxPixels / 1_000_000,
        maxMemoryUsageInMB: 1024,
      });
      return { width: img.width, height: img.height, data: img.data };
    }
    if (bytes.length >= 6 && bytes.toString("latin1", 0, 3) === "GIF") {
      const gif = new GifReader(new Uint8Array(bytes));
      if (gif.width * gif.height > maxPixels) return "the image is larger than the limit";
      const data = new Uint8Array(gif.width * gif.height * 4);
      gif.decodeAndBlitFrameRGBA(0, data);
      return { width: gif.width, height: gif.height, data };
    }
  } catch (e) {
    return `the image could not be decoded (${(e as Error).message.slice(0, 80)})`;
  }
  return "covers must be PNG, JPEG or GIF images";
}

/** Area-averaging downscale, compositing transparency onto white (JPEG has no alpha). */
export function scaleRgba(src: Rgba, width: number, height: number): Rgba {
  const out = new Uint8Array(width * height * 4);
  const sx = src.width / width;
  const sy = src.height / height;
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let yy = y0; yy < y1 && yy < src.height; yy++) {
        for (let xx = x0; xx < x1 && xx < src.width; xx++) {
          const i = (yy * src.width + xx) * 4;
          const a = src.data[i + 3]! / 255;
          r += src.data[i]! * a + 255 * (1 - a);
          g += src.data[i + 1]! * a + 255 * (1 - a);
          b += src.data[i + 2]! * a + 255 * (1 - a);
          n++;
        }
      }
      const o = (y * width + x) * 4;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = 255;
    }
  }
  return { width, height, data: out };
}

/** Decode an image and produce the standard cover sizes. */
export function makeCover(bytes: Buffer, maxPixels: number): CoverResult {
  const img = decode(bytes, maxPixels);
  if (typeof img === "string") return { ok: false, reason: img };
  if (img.width < 1 || img.height < 1) return { ok: false, reason: "the image is empty" };
  const id = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
  const images: CoverImage[] = [];
  for (const [size, target] of Object.entries(COVER_WIDTHS) as [CoverSize, number][]) {
    const width = Math.min(target, img.width);
    const height = Math.max(1, Math.round((img.height * width) / img.width));
    const scaled = width === img.width ? scaleRgba(img, img.width, img.height) : scaleRgba(img, width, height);
    const data = jpeg.encode({ data: Buffer.from(scaled.data), width: scaled.width, height: scaled.height }, 85).data;
    images.push({ size, mediaType: "image/jpeg", width: scaled.width, height: scaled.height, data });
  }
  return { ok: true, id, images };
}

function escapeXml(s: string): string {
  // Characters XML cannot hold are dropped, so a stray control character never breaks the image.
  return (
    s
      // eslint-disable-next-line no-control-regex -- stripping control characters is the point
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
      .replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`)
  );
}

/** Break text into lines of at most `max` characters, at spaces where possible. */
function wrap(text: string, max: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const chars = [...word];
    const w = chars.length > max ? chars.slice(0, max - 1).join("") + "…" : word;
    if (!line) line = w;
    else if (line.length + 1 + w.length <= max) line += " " + w;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1]!.replace(/.?$/, "…");
    return kept;
  }
  return lines;
}

/** Background colours for generated covers, all with white text above 4.5:1 contrast. */
const PALETTE = ["#1f3a5f", "#5b2a3c", "#2f4f3a", "#4a3b6b", "#6b3a1f", "#2b4c5c", "#3d3d3d", "#5c4a1f"];

/**
 * A generated typographic cover (LIB-32): the title and authors on a colour chosen from the title, so
 * the same book always looks the same. Plain SVG with no scripts, fonts or references.
 */
export function generatedCoverSvg(title: string, authors: string[]): string {
  const hash = createHash("sha256").update(title).digest();
  const bg = PALETTE[hash[0]! % PALETTE.length]!;
  const titleLines = wrap(title || "Untitled", 16, 5);
  const authorLines = wrap(authors.join(", "), 24, 2);
  const titleSvg = titleLines
    .map((l, i) => `<text x="200" y="${150 + i * 46}" font-size="38" font-weight="700">${escapeXml(l)}</text>`)
    .join("");
  const authorSvg = authorLines
    .map((l, i) => `<text x="200" y="${470 + i * 30}" font-size="24">${escapeXml(l)}</text>`)
    .join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 600" width="400" height="600" role="img">` +
    `<rect width="400" height="600" fill="${bg}"/>` +
    `<rect x="20" y="20" width="360" height="560" fill="none" stroke="#ffffff" stroke-opacity="0.5" stroke-width="2"/>` +
    `<g fill="#ffffff" font-family="Georgia, 'Times New Roman', serif" text-anchor="middle">${titleSvg}${authorSvg}</g>` +
    `</svg>`
  );
}
