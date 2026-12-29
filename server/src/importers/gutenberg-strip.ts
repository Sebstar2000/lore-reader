// SPDX-License-Identifier: AGPL-3.0-only
// Stripping a Project Gutenberg EPUB (LIB-55). The source's licence lets anyone use the text freely once
// the licence and every reference to the source's trademark are removed; otherwise the licence must stay
// intact. So the stripper removes the source's header and licence footer, the generated cover and cover
// page, its generator marks, identifiers and links, and then checks that no reference is left. If one is
// (for example a book that mentions the source in its own text), the file is used unchanged, licence and
// all: stripped completely or not at all, never partly. The preflight then shows the licence section,
// preselected for exclusion as usual (LIB-24).
//
// The output is deterministic for the same input (stable entry order, no timestamps), so two instances
// importing the same file get the same content version (LD1).
import { type ArchiveLimits, ZipReader } from "../library/zip.ts";
import { zip } from "../library/zip-write.ts";

const MARK = /gutenberg/i;
const TEXT_FILE = /\.(x?html?|opf|ncx|css|xml|txt|svg)$/i;

export interface StripResult {
  bytes: Buffer;
  treatment: "stripped" | "unchanged";
  removed: string[];
  /** The edition as the source's header states it, when it does. */
  edition: string | null;
  /** The rights statement in the package metadata, if any. */
  rights: string | null;
  /** ISBNs the package declared (LIB-28a), digits only, read before identifiers are rewritten. */
  isbns: string[];
}

/** ISBN-10 or ISBN-13 values among the package's identifiers. */
function isbnsOf(opf: string): string[] {
  const out: string[] = [];
  for (const m of opf.matchAll(/<dc:identifier\b([^>]*)>([^<]*)<\/dc:identifier>/g)) {
    const raw = decodeEntities(m[2]!).trim();
    const marked = /^urn:isbn:/i.test(raw) || /scheme="isbn"/i.test(m[1]!);
    const digits = raw
      .replace(/^urn:isbn:/i, "")
      .replace(/[^0-9Xx]/g, "")
      .toUpperCase();
    const shaped = /^97[89]\d{10}$/.test(digits) || (/^\d{9}[\dX]$/.test(digits) && /^[\d\s-]+[Xx]?$/.test(raw));
    if ((marked || shaped) && (digits.length === 10 || digits.length === 13) && !out.includes(digits)) out.push(digits);
  }
  return out;
}

interface Item {
  tag: string;
  id: string;
  href: string;
  path: string;
  mediaType: string;
  properties: string;
}

function attr(tag: string, name: string): string {
  return new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function plain(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function resolve(base: string, href: string): string {
  const parts = (base ? base.split("/") : []).concat(decodeURIComponent(href.split("#")[0]!).split("/"));
  const out: string[] = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
}

function dirOf(p: string): string {
  const i = p.lastIndexOf("/");
  return i === -1 ? "" : p.slice(0, i);
}

/**
 * Remove navigation entries for removed files or for the source's header and footer anchors. Lengths are
 * bounded, so a page of unclosed tags cannot make the search quadratic.
 */
function pruneNav(text: string, isRemoved: (href: string) => boolean): string {
  let out = text;
  for (let i = 0; i < 3; i++) {
    out = out.replace(
      /[ \t]{0,200}<li\b[^>]{0,500}>\s{0,200}<a\b[^>]{0,500}?href="([^"]{1,1000})"[^>]{0,500}>[\s\S]{0,2000}?<\/a>\s{0,200}<\/li>\n?/g,
      (li, href: string) => (isRemoved(href) ? "" : li),
    );
  }
  return out.replace(
    /[ \t]{0,200}<navPoint\b[^>]{0,500}>\s{0,200}<navLabel>[\s\S]{0,2000}?<\/navLabel>\s{0,200}<content src="([^"]{1,1000})"\s{0,200}\/>\s{0,200}<\/navPoint>\n?/g,
    (np, src: string) => (isRemoved(src) ? "" : np),
  );
}

/** The edition line from the source's header: release date, ebook number and last update. */
function editionFrom(header: string, sourceId: string): string | null {
  const t = plain(header);
  const released = /Release date\s*:\s*([^[]+?)\s*\[/i.exec(t)?.[1];
  const updated = /Most recently updated\s*:\s*(.+?)(?:\s+Language\b|\s+Other information\b|\s+Credits\b|$)/i.exec(
    t,
  )?.[1];
  if (!released) return null;
  return `eBook #${sourceId}, released ${released.trim()}${updated ? `, last updated ${updated.trim()}` : ""}`;
}

export function stripGutenbergEpub(input: Buffer, sourceId: string, limits: ArchiveLimits): StripResult {
  const reader = new ZipReader(input, limits);
  const files = new Map<string, Buffer>();
  for (const name of reader.names) {
    if (name.endsWith("/")) continue;
    files.set(name, reader.read(name)!);
  }
  const text = (p: string): string => files.get(p)!.toString("utf8");
  const container = files.get("META-INF/container.xml")?.toString("utf8") ?? "";
  const opfPath = /full-path="([^"]+)"/.exec(container)?.[1];
  let isbns: string[] = [];
  const unchanged = (rights: string | null, edition: string | null = null): StripResult => ({
    bytes: input,
    treatment: "unchanged",
    removed: [],
    edition,
    rights,
    isbns,
  });
  if (!opfPath || !files.has(opfPath)) return unchanged(null);
  let opf = text(opfPath);
  isbns = isbnsOf(opf);
  const rights = /<dc:rights\b[^>]*>([^<]*)<\/dc:rights>/.exec(opf)?.[1]?.trim() ?? null;
  const title = decodeEntities(/<dc:title\b[^>]*>([^<]*)<\/dc:title>/.exec(opf)?.[1]?.trim() ?? "");
  const opfDir = dirOf(opfPath);
  const items: Item[] = [...opf.matchAll(/<item\b[^>]*\/?>/g)].map((m) => {
    const tag = m[0];
    const href = attr(tag, "href");
    return {
      tag,
      id: attr(tag, "id"),
      href,
      path: resolve(opfDir, href),
      mediaType: attr(tag, "media-type"),
      properties: attr(tag, "properties"),
    };
  });

  const removedPaths = new Set<string>();
  const removed: string[] = [];
  const note = (s: string): void => {
    if (!removed.includes(s)) removed.push(s);
  };
  let edition: string | null = null;

  // The generated cover image and the page that wraps it.
  for (const it of items) {
    if (
      /\bcover-image\b/.test(it.properties) ||
      it.id === "coverpage-wrapper" ||
      /(^|\/)wrap\d+\.x?html$/.test(it.path)
    ) {
      removedPaths.add(it.path);
      note("generated cover and cover page");
    }
  }

  // Content documents: the header and licence footer, generator marks, and titles naming the source.
  for (const it of items) {
    if (removedPaths.has(it.path) || !/html/.test(it.mediaType) || !files.has(it.path)) continue;
    let t = text(it.path);
    const isNav = /\bnav\b/.test(it.properties);
    t = t.replace(/<header\b[^>]*\bid="pg-header"[^>]*>[\s\S]*?<\/header>/, (h) => {
      edition ??= editionFrom(h, sourceId);
      note("source header (licence notice, catalogue details and producer credits)");
      return "";
    });
    t = t.replace(/<(footer|section|div)\b[^>]*\bid="pg-footer"[^>]*>[\s\S]*<\/\1>\s*(?=<\/body>)/, () => {
      note("source licence footer");
      return "";
    });
    t = t.replace(/[ \t]*<meta\s+name="(?:dtb:)?generator"[^>]*\/>\n?/g, () => {
      note("generator metadata");
      return "";
    });
    t = t.replace(/<meta\s+name="dtb:uid"\s+content="[^"]*"\s*\/>/, `<meta name="dtb:uid" content="${sourceId}"/>`);
    t = t.replace(/<title>([\s\S]*?)<\/title>/, (m, inner: string) =>
      MARK.test(inner) ? `<title>${escapeXml(title)}</title>` : m,
    );
    const body = /<body\b[^>]*>([\s\S]*)<\/body>/.exec(t)?.[1] ?? "";
    if (!isNav && plain(body) === "" && !/<(img|svg|image)\b/i.test(body)) {
      removedPaths.add(it.path);
      continue;
    }
    files.set(it.path, Buffer.from(t, "utf8"));
  }

  // Navigation: entries for removed files and for the header and footer anchors.
  const isRemovedHref = (base: string) => (href: string) =>
    /#pg-(header|footer)/.test(href) || removedPaths.has(resolve(base, href));
  for (const it of items) {
    if (removedPaths.has(it.path) || !files.has(it.path)) continue;
    const isNcx = it.mediaType === "application/x-dtbncx+xml";
    if (!isNcx && !/\bnav\b/.test(it.properties)) continue;
    let t = pruneNav(text(it.path), isRemovedHref(dirOf(it.path)));
    t = t.replace(/[ \t]*<meta\s+name="dtb:generator"[^>]*\/>\n?/g, "");
    t = t.replace(/<meta\s+name="dtb:uid"\s+content="[^"]*"\s*\/>/, `<meta name="dtb:uid" content="${sourceId}"/>`);
    files.set(it.path, Buffer.from(t, "utf8"));
  }

  // Style rules written for the removed licence footer.
  for (const it of items) {
    if (it.mediaType !== "text/css" || !files.has(it.path)) continue;
    const css = text(it.path);
    const next = css.replace(/[^{}]*gutenberg[^{}]*\{[^}]*\}\n?/gi, "");
    if (next !== css) files.set(it.path, Buffer.from(next, "utf8"));
  }

  // The package: identifiers, source links and comments, and the removed items.
  const removedIds = new Set(items.filter((i) => removedPaths.has(i.path)).map((i) => i.id));
  opf = opf.replace(/<!--[\s\S]*?-->\n?/g, "");
  opf = opf.replace(/(<dc:identifier\b[^>]*>)[^<]*(<\/dc:identifier>)/g, `$1${sourceId}$2`);
  opf = opf.replace(/[ \t]*<dc:source\b[^>]*>[^<]*<\/dc:source>\n?/g, "");
  opf = opf.replace(/[ \t]*<dc:publisher\b[^>]*>[^<]*<\/dc:publisher>\n?/g, (m) => (MARK.test(m) ? "" : m));
  opf = opf.replace(/[ \t]*<meta\s+name="cover"[^>]*\/>\n?/g, "");
  opf = opf.replace(/[ \t]*<item\b[^>]*\/?>\n?/g, (tag) => (removedIds.has(attr(tag, "id")) ? "" : tag));
  opf = opf.replace(/[ \t]*<itemref\b[^>]*\/?>\n?/g, (tag) => (removedIds.has(attr(tag, "idref")) ? "" : tag));
  opf = opf.replace(/[ \t]*<reference\b[^>]*\/?>\n?/g, (tag) =>
    removedPaths.has(resolve(opfDir, attr(tag, "href"))) ? "" : tag,
  );
  opf = opf.replace(/[ \t]*<guide>\s*<\/guide>\n?/g, "");
  files.set(opfPath, Buffer.from(opf, "utf8"));
  note("source identifiers and links in the package metadata");
  for (const p of removedPaths) files.delete(p);

  // Completely or not at all.
  for (const [name, data] of files) {
    if (TEXT_FILE.test(name) && MARK.test(data.toString("utf8"))) return unchanged(rights, edition);
  }
  const names = [...files.keys()];
  const ordered = ["mimetype", ...names.filter((n) => n !== "mimetype")].filter((n) => files.has(n));
  return {
    bytes: zip(ordered.map((n) => ({ name: n, data: files.get(n)!, store: n === "mimetype" }))),
    treatment: "stripped",
    removed,
    edition,
    rights,
    isbns,
  };
}
