// SPDX-License-Identifier: AGPL-3.0-only
// Image sanitising (LIB-11). Raster images are decoded and re-encoded, which drops every metadata chunk
// and anything a hostile file hides after the pixels: PNG stays PNG, JPEG stays JPEG, GIF becomes PNG
// (first frame). Other raster formats are dropped with a warning. SVG is kept only if every element is
// on an allowlist, with no scripts, event handlers, foreign objects, styles or references outside itself.
import { createHash } from "node:crypto";
import jpeg from "jpeg-js";
import { GifReader } from "omggif";
import { PNG } from "pngjs";
import { imageProblem } from "./image-check.ts";
import { type Element, isTag, isText, parseXml } from "./xml.ts";

export interface ImageLimits {
  /** Largest image, in pixels. */
  maxPixels: number;
}

export type SanitisedImage =
  | { ok: true; bytes: Buffer; mediaType: string; width?: number; height?: number; id: string }
  | { ok: false; reason: string };

const assetId = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex").slice(0, 32);

function sniff(bytes: Buffer): "png" | "jpeg" | "gif" | "svg" | undefined {
  if (bytes.length >= 8 && bytes.readUInt32BE(0) === 0x89504e47) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 6 && bytes.toString("latin1", 0, 3) === "GIF") return "gif";
  const head = bytes.toString("utf8", 0, Math.min(bytes.length, 1024));
  if (/<svg[\s>]/.test(head)) return "svg";
  return undefined;
}

export function sanitiseImage(bytes: Buffer, limits: ImageLimits): SanitisedImage {
  const kind = sniff(bytes);
  try {
    const problem = imageProblem(bytes, limits.maxPixels);
    if (problem) return { ok: false, reason: problem };
    switch (kind) {
      case "png": {
        const png = PNG.sync.read(bytes);
        const out = PNG.sync.write(png, { colorType: 6 });
        return { ok: true, bytes: out, mediaType: "image/png", width: png.width, height: png.height, id: assetId(out) };
      }
      case "jpeg": {
        const img = jpeg.decode(bytes, {
          useTArray: true,
          formatAsRGBA: true,
          maxResolutionInMP: limits.maxPixels / 1_000_000,
          maxMemoryUsageInMB: 1024,
        });
        const out = jpeg.encode({ data: img.data, width: img.width, height: img.height }, 90).data;
        return {
          ok: true,
          bytes: out,
          mediaType: "image/jpeg",
          width: img.width,
          height: img.height,
          id: assetId(out),
        };
      }
      case "gif": {
        const gif = new GifReader(new Uint8Array(bytes));
        const png = new PNG({ width: gif.width, height: gif.height });
        gif.decodeAndBlitFrameRGBA(0, png.data as unknown as Uint8Array);
        const out = PNG.sync.write(png, { colorType: 6 });
        return { ok: true, bytes: out, mediaType: "image/png", width: gif.width, height: gif.height, id: assetId(out) };
      }
      case "svg": {
        const svg = sanitiseSvg(bytes.toString("utf8"));
        if (!svg.ok) return svg;
        const out = Buffer.from(svg.text, "utf8");
        return { ok: true, bytes: out, mediaType: "image/svg+xml", id: assetId(out) };
      }
      default:
        return { ok: false, reason: "the image format is not supported" };
    }
  } catch (e) {
    return { ok: false, reason: `the image could not be decoded (${(e as Error).message.slice(0, 80)})` };
  }
}

const SVG_ELEMENTS = new Set([
  "svg",
  "g",
  "defs",
  "title",
  "desc",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "lineargradient",
  "radialgradient",
  "stop",
  "clippath",
  "symbol",
  "use",
  "mask",
  "pattern",
]);
const SVG_ATTRIBUTES = new Set([
  "id",
  "class",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "d",
  "points",
  "width",
  "height",
  "viewbox",
  "preserveaspectratio",
  "transform",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "stroke-miterlimit",
  "opacity",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "text-anchor",
  "dx",
  "dy",
  "offset",
  "stop-color",
  "stop-opacity",
  "gradientunits",
  "gradienttransform",
  "clip-path",
  "clip-rule",
  "mask",
  "patternunits",
  "xmlns",
  "xmlns:xlink",
  "version",
  "href",
  "xlink:href",
  "xml:space",
  "visibility",
  "display",
]);

/** Most elements an SVG may draw once every `use`, pattern, mask and clip path is followed. */
const MAX_SVG_EXPANSION = 100_000;

/**
 * How many elements a renderer draws: a few nested `use` elements can multiply into billions and freeze
 * the reader's browser. References that lead back to themselves count as infinite.
 */
function expandedSize(root: Element): number {
  const byId = new Map<string, Element>();
  const index = (el: Element): void => {
    const id = el.attribs["id"];
    if (id && !byId.has(id)) byId.set(id, el);
    for (const c of el.children) if (isTag(c)) index(c);
  };
  index(root);
  const sizes = new Map<Element, number>();
  const size = (el: Element): number => {
    const known = sizes.get(el);
    if (known !== undefined) return known;
    sizes.set(el, Number.POSITIVE_INFINITY); // Until it is known: a reference back to here is a cycle.
    let n = 1;
    for (const [k, v] of Object.entries(el.attribs)) {
      const key = k.toLowerCase();
      const ref = key === "href" || key === "xlink:href" ? /^#(.+)$/.exec(v) : /url\s*\(\s*['"]?#([^'")]+)/i.exec(v);
      const target = ref ? byId.get(ref[1]!.trim()) : undefined;
      if (target) n += size(target);
    }
    for (const c of el.children) if (isTag(c)) n += size(c);
    sizes.set(el, n);
    return n;
  };
  return size(root);
}

/** Keep an SVG only if all of it is on the allowlist; unknown presentation attributes are removed. */
export function sanitiseSvg(text: string): { ok: true; text: string } | { ok: false; reason: string } {
  const doc = parseXml(text);
  const root = doc.children.find(isTag);
  if (!root || root.name.toLowerCase() !== "svg") return { ok: false, reason: "the SVG has no svg root" };
  const problems: string[] = [];
  if (expandedSize(root) > MAX_SVG_EXPANSION) problems.push("too many repeated parts");
  const serialise = (el: Element): string => {
    const name = el.name.toLowerCase();
    if (!SVG_ELEMENTS.has(name)) {
      problems.push(`element ${el.name}`);
      return "";
    }
    let out = `<${el.name}`;
    for (const [k, v] of Object.entries(el.attribs)) {
      const key = k.toLowerCase();
      if (key.startsWith("on")) {
        problems.push("event handler");
        continue;
      }
      if (key === "href" || key === "xlink:href") {
        if (!/^#[\w.-]+$/.test(v)) problems.push("external reference");
      }
      if (/url\s*\(\s*(?!['"]?#)/i.test(v)) problems.push("external reference");
      if (!SVG_ATTRIBUTES.has(key)) continue;
      // A CSS escape can spell url() in a way the check above does not see.
      if (v.includes("\\")) problems.push("escaped characters in an attribute");
      out += ` ${k}="${escapeXml(v)}"`;
    }
    out += ">";
    for (const c of el.children) {
      if (isTag(c)) out += serialise(c);
      else if (isText(c)) out += escapeXml(c.data);
    }
    return out + `</${el.name}>`;
  };
  const body = serialise(root);
  if (problems.length) return { ok: false, reason: `the SVG has ${[...new Set(problems)].join(", ")}` };
  return { ok: true, text: body };
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
