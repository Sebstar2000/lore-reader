// SPDX-License-Identifier: AGPL-3.0-only
// EPUB 2 and 3 (reflowable) to a RawBook (LIB-1, LIB-5, LIB-9 to LIB-15). Parsed in-process from the
// archive: no network, no scripts, no source CSS; only canonical block types and marks come out.
//
// Sections follow the source's navigation (EPUB 3 nav, else NCX), not file boundaries: a spine file with
// no navigation entry at its start continues the section before it (a chapter split across files),
// unless it is outside the reading order or there is no navigation at all. Footnotes in body text move
// to a generated notes section right after their section (LIB-13, LD2).
import type { BlockType, SectionRole } from "@lore/api";
import { DomUtils } from "htmlparser2";
import { type CoverImage, makeCover } from "./covers.ts";
import { sanitiseImage, sanitiseSvg, type ImageLimits } from "./images.ts";
import { coverItemId, readOpfMetadata } from "./opf-metadata.ts";
import { normaliseText, TextBuilder, type OpenMark } from "./normalise.ts";
import { proposeRoles, type SectionSignals } from "./roles.ts";
import { CONVERTERS, type RawAsset, type RawBlock, type RawBook, type RawSection, type Warning } from "./types.ts";
import {
  attr,
  type ChildNode,
  childElements,
  type Document,
  type Element,
  findAll,
  findFirst,
  isTag,
  isText,
  localName,
  parseXhtml,
  parseXml,
  resolveHref,
  semanticTypes,
  textContent,
} from "./xml.ts";
import { ArchiveError, type ArchiveLimits, ZipReader } from "./zip.ts";

export type ConversionErrorCode =
  | "drm-protected"
  | "invalid-archive"
  | "archive-limits"
  | "invalid-epub"
  | "empty-book"
  | "unsupported-format"
  | "conversion-timeout";

/** EPUB 2 guide reference types, as EPUB 3 structural semantics. */
const GUIDE_TYPES: Record<string, string> = {
  cover: "cover",
  "title-page": "titlepage",
  toc: "toc",
  index: "index",
  glossary: "glossary",
  acknowledgements: "acknowledgments",
  bibliography: "bibliography",
  colophon: "colophon",
  "copyright-page": "copyright-page",
  dedication: "dedication",
  epigraph: "epigraph",
  foreword: "foreword",
  loi: "loi",
  lot: "lot",
  notes: "endnotes",
  preface: "preface",
};

export class ConversionError extends Error {
  readonly code: ConversionErrorCode;

  constructor(code: ConversionErrorCode, message: string) {
    super(message);
    this.name = "ConversionError";
    this.code = code;
  }
}

export type ConvertLimits = ArchiveLimits & ImageLimits;

export interface Converted {
  book: RawBook;
  assets: Map<string, Buffer>;
  /** The declared cover in standard sizes (LIB-32). */
  cover?: CoverImage[];
}

/** Font obfuscation is not DRM (LIB-5); anything else encrypted is. */
const FONT_OBFUSCATION = new Set(["http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"]);

export function openEpub(bytes: Uint8Array, limits: ArchiveLimits): ZipReader {
  let zip: ZipReader;
  try {
    zip = new ZipReader(bytes, limits);
  } catch (e) {
    if (e instanceof ArchiveError) {
      if (e.reason === "encrypted") throw new ConversionError("drm-protected", "The book is encrypted (DRM).");
      if (e.reason === "limits") throw new ConversionError("archive-limits", e.message);
      throw new ConversionError("invalid-archive", e.message);
    }
    throw e;
  }
  return zip;
}

/** Refuse DRM-protected books with a plain message; Lore never removes DRM. */
export function checkDrm(zip: ZipReader): void {
  if (zip.has("META-INF/rights.xml")) throw new ConversionError("drm-protected", "The book is protected by DRM.");
  const enc = guard(() => zip.readText("META-INF/encryption.xml"));
  if (enc === undefined) return;
  for (const m of findAll(parseXml(enc), "encryptionmethod")) {
    const alg = attr(m, "Algorithm") ?? "";
    if (!FONT_OBFUSCATION.has(alg)) throw new ConversionError("drm-protected", "The book is protected by DRM.");
  }
}

/** Is this archive an EPUB? (the `mimetype` entry, or a container file). */
export function looksLikeEpub(zip: ZipReader): boolean {
  const small = (zip.size("mimetype") ?? 0) <= 1024;
  const mt = small ? guard(() => zip.readText("mimetype"))?.trim() : undefined;
  return mt === "application/epub+zip" || zip.has("META-INF/container.xml");
}

function guard<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof ArchiveError) {
      throw new ConversionError(e.reason === "limits" ? "archive-limits" : "invalid-archive", e.message);
    }
    throw e;
  }
}

interface ManifestItem {
  id: string;
  path: string;
  mediaType: string;
  properties: string[];
}

interface TocEntry {
  label: string;
  path: string;
  fragment?: string;
  level: number;
  hasChildren: boolean;
}

const SKIP = new Set([
  "head",
  "script",
  "style",
  "noscript",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "select",
  "textarea",
  "template",
  "audio",
  "video",
  "canvas",
  "map",
  "link",
  "meta",
  "title",
  "source",
  "track",
]);
const LEAF_BLOCKS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "dt",
  "dd",
  "pre",
  "address",
  "caption",
  "summary",
  "figcaption",
]);
const CONTAINERS = new Set([
  "div",
  "section",
  "article",
  "aside",
  "header",
  "footer",
  "main",
  "body",
  "blockquote",
  "ol",
  "ul",
  "dl",
  "hgroup",
  "details",
  "center",
  "nav",
  "figure",
  "html",
  "fieldset",
  "dialog",
  "menu",
]);
const NOTE_TYPES = new Set(["footnote", "endnote", "rearnote", "note"]);

function isBlockish(el: Element): boolean {
  const n = localName(el);
  return LEAF_BLOCKS.has(n) || CONTAINERS.has(n) || n === "table" || n === "hr" || n === "figure";
}

function hasBlockDescendant(el: Element): boolean {
  return el.children.some((c) => isTag(c) && (isBlockish(c) || hasBlockDescendant(c)));
}

export function convertEpub(bytes: Uint8Array, limits: ConvertLimits): Converted {
  const zip = openEpub(bytes, limits);
  if (!looksLikeEpub(zip)) throw new ConversionError("unsupported-format", "The archive is not an EPUB.");
  checkDrm(zip);
  return new EpubConverter(zip, limits).run();
}

class EpubConverter {
  private readonly zip: ZipReader;
  private readonly limits: ConvertLimits;
  private readonly warnings: Warning[] = [];
  private readonly assets = new Map<string, Buffer>();
  private readonly assetRecords = new Map<string, RawAsset>();
  private readonly imageCache = new Map<string, string | null>();
  private manifest = new Map<string, ManifestItem>();
  private opfPath = "";
  private bookLang = "";

  // Walk state.
  private sections: (RawSection & { signals: SectionSignals; isNotes: boolean })[] = [];
  private current: (RawSection & { signals: SectionSignals; isNotes: boolean }) | undefined;
  private readonly movedNotes = new Map<string, RawBlock[]>();
  private readonly tocTargets = new Map<string, TocEntry>();
  private readonly usedTargets = new Set<string>();
  private readonly anchorBlock = new Map<string, string>();
  private readonly docFirstBlock = new Map<string, string>();
  private pendingIds: string[] = [];
  private path = "";
  private docBlocks = 0;
  private builder: TextBuilder | undefined;
  private builderType: BlockType = "paragraph";
  private builderLang: string | undefined;
  private noteBuilder: TextBuilder | undefined;
  private noteLabel: string | undefined;
  private readonly stack: Element[] = [];
  private readonly noteIds = new Set<string>();
  private readonly noterefAnchors = new Set<string>();
  private landmarkBody: string | undefined;
  /** Semantic types from the EPUB 2 guide, by file. */
  private readonly guideTypes = new Map<string, string>();
  private landmarkBack: string | undefined;
  private bodyStarted = false;
  private backStarted = false;
  private nonLinearDoc = false;

  constructor(zip: ZipReader, limits: ConvertLimits) {
    this.zip = zip;
    this.limits = limits;
  }

  run(): Converted {
    const opf = this.readOpf();
    const spine = opf.spine.filter((s) => this.manifest.get(s.idref)?.mediaType.includes("html"));
    if (spine.length === 0) throw new ConversionError("invalid-epub", "The EPUB has no readable content documents.");
    const toc = this.readToc(opf.tocId);
    const spinePaths = new Set(spine.map((s) => this.manifest.get(s.idref)!.path));
    for (const e of toc) {
      if (!spinePaths.has(e.path)) continue;
      const key = e.fragment ? `${e.path}#${e.fragment}` : e.path;
      if (!this.tocTargets.has(key)) this.tocTargets.set(key, e);
    }

    const docs = new Map<string, Document>();
    for (const s of spine) {
      const item = this.manifest.get(s.idref)!;
      const text = guard(() => this.zip.readText(item.path));
      if (text === undefined) {
        this.warn("missing-asset", `A content document is missing: ${item.path}`);
        continue;
      }
      docs.set(item.path, parseXhtml(text));
    }
    this.findNotes(docs);

    for (const s of spine) {
      const item = this.manifest.get(s.idref)!;
      const doc = docs.get(item.path);
      if (!doc) continue;
      this.walkDocument(item.path, doc, !s.linear, toc.length === 0);
    }
    this.flush();

    for (const key of this.tocTargets.keys()) {
      if (!this.usedTargets.has(key)) this.warn("unresolved-link", `A table of contents entry points nowhere: ${key}`);
    }
    return this.finish();
  }

  private warn(code: Warning["code"], message: string, section?: string): void {
    if (this.warnings.length >= 200) return;
    this.warnings.push(section === undefined ? { code, message } : { code, message, section });
  }

  // ---- Package ----

  private readOpf(): {
    spine: { idref: string; linear: boolean }[];
    tocId: string | undefined;
    metadata: RawBook["metadata"];
  } {
    const container = guard(() => this.zip.readText("META-INF/container.xml"));
    if (container === undefined) throw new ConversionError("invalid-epub", "The EPUB has no container file.");
    const rootfile = findAll(parseXml(container), "rootfile").find(
      (r) => (attr(r, "media-type") ?? "application/oebps-package+xml") === "application/oebps-package+xml",
    );
    const full = rootfile ? attr(rootfile, "full-path") : undefined;
    const resolved = full ? resolveHref("", full) : undefined;
    if (!resolved) throw new ConversionError("invalid-epub", "The EPUB names no package document.");
    this.opfPath = resolved.path;
    const opfText = guard(() => this.zip.readText(this.opfPath));
    if (opfText === undefined) throw new ConversionError("invalid-epub", "The EPUB's package document is missing.");
    const opf = parseXml(opfText);
    const pkg = findFirst(opf, "package");
    if (!pkg) throw new ConversionError("invalid-epub", "The EPUB's package document is not valid.");

    for (const item of findAll(opf, "item")) {
      const href = attr(item, "href");
      const id = attr(item, "id");
      const r = href ? resolveHref(this.opfPath, href) : undefined;
      if (!id || !r) continue;
      this.manifest.set(id, {
        id,
        path: r.path,
        mediaType: (attr(item, "media-type") ?? "").toLowerCase(),
        properties: (attr(item, "properties") ?? "").split(/\s+/).filter(Boolean),
      });
    }
    const spineEl = findFirst(opf, "spine");
    const spine = findAll(spineEl ?? opf, "itemref").map((i) => ({
      idref: attr(i, "idref") ?? "",
      linear: (attr(i, "linear") ?? "yes") !== "no",
    }));

    // Metadata needed by the import (LIB-28 metadata arrives at M05).
    const meta = findFirst(opf, "metadata");
    const title = meta ? findAll(meta, "title").map((t) => normaliseText(textContent(t)))[0] : undefined;
    const lang = meta ? findAll(meta, "language").map((t) => textContent(t).trim())[0] : undefined;
    this.bookLang = (lang ?? attr(pkg, "xml:lang") ?? "").toLowerCase();
    const uid = attr(pkg, "unique-identifier");
    const identifiers: { scheme: string; value: string }[] = [];
    let unique: string | undefined;
    for (const el of meta ? findAll(meta, "identifier") : []) {
      const value = normaliseText(textContent(el));
      if (!value) continue;
      const scheme = identifierScheme(value, attr(el, "scheme"));
      identifiers.push({ scheme, value });
      if (uid && attr(el, "id") === uid) unique = value;
    }
    const isbn13 = identifiers.find((i) => i.scheme === "isbn" && isbnDigits(i.value).length === 13);
    const isbn10 = identifiers.find((i) => i.scheme === "isbn" && isbnDigits(i.value).length === 10);
    const strongest = isbn13
      ? `isbn:${isbnDigits(isbn13.value)}`
      : isbn10
        ? `isbn:${isbnDigits(isbn10.value)}`
        : (unique ?? identifiers[0]?.value);

    // The EPUB 2 guide: where the body starts, and the semantic type of each file it names (cover,
    // title page, contents, notes, appendix...). EPUB 3 nav landmarks are read with the nav, below.
    for (const ref of findAll(opf, "reference")) {
      const type = (attr(ref, "type") ?? "").toLowerCase();
      const r = resolveHref(this.opfPath, attr(ref, "href") ?? "");
      if (!r) continue;
      if ((type === "text" || type === "bodymatter") && !this.landmarkBody) this.landmarkBody = r.path;
      const semantic = GUIDE_TYPES[type];
      if (semantic && !this.guideTypes.has(r.path)) this.guideTypes.set(r.path, semantic);
    }
    const metadata: RawBook["metadata"] = { identifiers, ...readOpfMetadata(meta) };
    if (title) metadata.title = title;
    if (lang) metadata.language = lang;
    if (strongest) metadata.strongestIdentifier = strongest;
    this.metadata = metadata;
    this.coverId = coverItemId(meta, this.manifest.values());
    return { spine, tocId: attr(spineEl ?? pkg, "toc"), metadata };
  }

  private metadata: RawBook["metadata"] = { identifiers: [] };
  private coverId: string | undefined;

  /** The declared cover image, scaled to the standard sizes; a cover that cannot be read is a warning. */
  private readCover(): { raw: NonNullable<RawBook["cover"]>; images: CoverImage[] } | undefined {
    const item = this.coverId ? this.manifest.get(this.coverId) : undefined;
    if (!item) return undefined;
    const bytes = guard(() => this.zip.read(item.path));
    if (bytes === undefined) {
      this.warn("missing-asset", `The cover image is missing: ${item.path}`);
      return undefined;
    }
    const r = makeCover(Buffer.from(bytes), this.limits.maxPixels);
    if (!r.ok) {
      this.warn("dropped-image", `The cover image was not used: ${r.reason}.`);
      return undefined;
    }
    return {
      raw: {
        id: r.id,
        sourceRef: item.path,
        sizes: r.images.map((i) => ({
          size: i.size,
          mediaType: i.mediaType,
          width: i.width,
          height: i.height,
          bytes: i.data.length,
        })),
      },
      images: r.images,
    };
  }

  private readToc(ncxId: string | undefined): TocEntry[] {
    const nav = [...this.manifest.values()].find((i) => i.properties.includes("nav"));
    if (nav) {
      const text = guard(() => this.zip.readText(nav.path));
      if (text !== undefined) {
        const doc = parseXhtml(text);
        const navs = findAll(doc, "nav");
        const landmarks = navs.find((n) => semanticTypes(n).includes("landmarks"));
        for (const a of landmarks ? findAll(landmarks, "a") : []) {
          const types = semanticTypes(a);
          const r = resolveHref(nav.path, attr(a, "href") ?? "");
          if (!r) continue;
          if (types.includes("bodymatter") && !this.landmarkBody) this.landmarkBody = r.path;
          if (types.includes("backmatter") && !this.landmarkBack) this.landmarkBack = r.path;
        }
        const tocNav = navs.find((n) => semanticTypes(n).includes("toc"));
        if (tocNav) {
          const entries: TocEntry[] = [];
          const ol = childElements(tocNav).find((c) => localName(c) === "ol");
          if (ol) this.readNavList(ol, nav.path, 1, entries);
          if (entries.length) return entries;
        }
      }
    }
    const ncx =
      (ncxId ? this.manifest.get(ncxId) : undefined) ??
      [...this.manifest.values()].find((i) => i.mediaType === "application/x-dtbncx+xml");
    if (!ncx) return [];
    const text = guard(() => this.zip.readText(ncx.path));
    if (text === undefined) return [];
    const navMap = findFirst(parseXml(text), "navmap");
    const entries: TocEntry[] = [];
    const walk = (el: Element, level: number): void => {
      for (const np of childElements(el).filter((c) => localName(c) === "navpoint")) {
        const label = normaliseText(textContent(findFirst(np, "navlabel") ?? np));
        const content = findFirst(np, "content");
        const r = content ? resolveHref(ncx.path, attr(content, "src") ?? "") : undefined;
        const children = childElements(np).filter((c) => localName(c) === "navpoint");
        if (r) entries.push(tocEntry(label, r, level, children.length > 0));
        walk(np, level + 1);
      }
    };
    if (navMap) walk(navMap, 1);
    return entries;
  }

  private readNavList(ol: Element, base: string, level: number, out: TocEntry[]): void {
    for (const li of childElements(ol).filter((c) => localName(c) === "li")) {
      const a = childElements(li).find((c) => localName(c) === "a" || localName(c) === "span");
      const sub = childElements(li).find((c) => localName(c) === "ol");
      const r = a ? resolveHref(base, attr(a, "href") ?? "") : undefined;
      if (a && r && attr(a, "href")) out.push(tocEntry(normaliseText(textContent(a)), r, level, !!sub));
      if (sub) this.readNavList(sub, base, level + 1, out);
    }
  }

  // ---- Notes (LIB-13) ----

  /** Find note containers (by semantics, by noteref targets, and by common footnote markup). */
  private findNotes(docs: Map<string, Document>): void {
    const byId = new Map<string, Element>();
    for (const [p, doc] of docs) {
      const walk = (n: Document | Element): void => {
        for (const c of n.children) {
          if (!isTag(c)) continue;
          const id = c.attribs["id"];
          if (id) byId.set(`${p}#${id}`, c);
          if (id && semanticTypes(c).some((t) => NOTE_TYPES.has(t))) this.noteIds.add(`${p}#${id}`);
          if (id && /\bfootnote\b|\bendnote\b/i.test(c.attribs["class"] ?? "") && !isInlineTag(c))
            this.noteIds.add(`${p}#${id}`);
          walk(c);
        }
      };
      walk(doc);
    }
    for (const [p, doc] of docs) {
      for (const a of findAll(doc, "a")) {
        const href = a.attribs["href"];
        const r = href ? resolveHref(p, href) : undefined;
        if (!r?.fragment) continue;
        const target = `${r.path}#${r.fragment}`;
        const t = byId.get(target);
        if (!t) continue;
        const semantic = semanticTypes(a).includes("noteref");
        const looksLike =
          /\bfnanchor\b|\bnoteref\b/i.test(a.attribs["class"] ?? "") ||
          (/^(footnote|fn|note)[-_]?\w*\d/i.test(r.fragment) && textContent(a).trim().length <= 6);
        if (!semantic && !looksLike) continue;
        // The note is the element with the id, or its block ancestor when the id sits on an inline anchor.
        let container: Element | null = t;
        while (container && isInlineTag(container)) container = container.parent as Element | null;
        if (!container || !isTag(container)) continue;
        const cid = container.attribs["id"] ?? `${r.fragment}`;
        if (!container.attribs["id"]) container.attribs["id"] = cid;
        this.noteIds.add(`${r.path}#${cid}`);
        if (container !== t) this.noteAlias.set(target, `${r.path}#${cid}`);
        if (a.attribs["id"]) this.noterefAnchors.add(`${p}#${a.attribs["id"]}`);
        a.attribs["data-lore-noteref"] = "1";
      }
    }
  }

  private readonly noteAlias = new Map<string, string>();

  // ---- Walk ----

  private walkDocument(path: string, doc: Document, nonLinear: boolean, noToc: boolean): void {
    this.flush();
    this.path = path;
    this.docBlocks = 0;
    this.nonLinearDoc = nonLinear;
    if (this.landmarkBody === path) this.bodyStarted = true;
    if (this.landmarkBack === path) this.backStarted = true;
    const entry = this.tocTargets.get(path);
    if (entry) this.startSection(entry, path);
    else if (!this.current || nonLinear || noToc || this.current.signals.nonLinear) this.startSection(undefined, path);
    const html = findFirst(doc, "html");
    const body = findFirst(doc, "body");
    if (html) this.stack.push(html);
    if (body) this.visitChildren(body);
    else this.visitChildren(doc as unknown as Element);
    if (html) this.stack.pop();
    this.flush();
  }

  private startSection(entry: TocEntry | undefined, key: string): void {
    this.flush();
    if (entry) this.usedTargets.add(key);
    let sourceRef = key;
    for (let n = 2; this.sections.some((s) => s.key === sourceRef); n++) sourceRef = `${key}~${n}`;
    const signals: SectionSignals = { types: [], blocks: [] };
    if (entry?.hasChildren) signals.hasChildren = true;
    if (this.nonLinearDoc) signals.nonLinear = true;
    if (!entry && this.tocTargets.size > 0 && this.usedTargets.size === 0) signals.beforeToc = true;
    const s: RawSection & { signals: SectionSignals; isNotes: boolean; typesSet?: boolean } = {
      key: sourceRef,
      sourceRef,
      level: entry?.level ?? 1,
      proposal: { role: "body", confidence: 0, reason: "" },
      blocks: signals.blocks,
      signals,
      isNotes: false,
    };
    if (entry?.label) s.title = entry.label;
    this.sections.push(s);
    this.current = s;
  }

  private visitChildren(el: Element): void {
    this.stack.push(el);
    for (const c of el.children) this.visit(c);
    this.stack.pop();
  }

  private visit(node: ChildNode): void {
    if (isText(node)) {
      this.text(node.data);
      return;
    }
    if (!isTag(node)) return;
    const el = node;
    const name = localName(el);
    const id = el.attribs["id"];
    if (id) {
      const target = `${this.path}#${id}`;
      const entry = this.tocTargets.get(target);
      if (entry && !this.usedTargets.has(target) && !this.noteBuilder) {
        this.stack.push(el);
        this.startSection(entry, target);
        this.stack.pop();
      }
      this.pendingIds.push(target);
    }
    if (SKIP.has(name)) return;
    const types = semanticTypes(el);

    if (types.includes("pagebreak")) {
      const label = attr(el, "aria-label") ?? el.attribs["title"] ?? normaliseText(textContent(el));
      const b = this.noteBuilder ?? this.ensureBuilder();
      b.point("pagebreak", label || undefined);
      return;
    }
    if (name === "br") {
      const b = this.noteBuilder ?? this.builder;
      if (b) {
        b.point("linebreak");
        b.append(" ");
      }
      return;
    }
    if (name === "math") {
      this.text(attr(el, "alttext") ?? textContent(el));
      return;
    }
    if (this.noteBuilder && types.includes("backlink")) return;
    if (this.noteBuilder && name === "a" && this.isBacklink(el)) {
      this.noteLabel ??= normaliseText(textContent(el)).replace(/^\[|\]$/g, "") || undefined;
      return;
    }
    if (!this.noteBuilder && id && this.noteIds.has(`${this.path}#${id}`) && !isInlineTag(el)) {
      this.note(el);
      return;
    }
    if (name === "img" || name === "image") {
      if (this.noteBuilder) return;
      this.figure([el], undefined);
      return;
    }
    if (name === "svg") {
      if (this.noteBuilder) return;
      this.inlineSvg(el);
      return;
    }
    if (name === "figure" && !this.noteBuilder) {
      const imgs = findAll(el, "img").concat(findAll(el, "image"));
      if (imgs.length > 0) {
        this.figure(imgs, findFirst(el, "figcaption"));
        return;
      }
    }
    if (name === "table" && !this.noteBuilder) {
      this.table(el);
      return;
    }
    if (name === "hr") {
      if (this.noteBuilder) return;
      this.flush();
      this.emit({ type: "separator", text: "", marks: [], attrs: {} });
      return;
    }
    if (name === "a") {
      this.anchor(el);
      return;
    }
    const lang = attr(el, "lang");
    if (LEAF_BLOCKS.has(name) || CONTAINERS.has(name)) {
      if (this.noteBuilder) {
        if (this.noteBuilder.hasText()) {
          this.noteBuilder.point("linebreak");
          this.noteBuilder.append(" ");
        }
        this.visitChildren(el);
        return;
      }
      this.flush();
      if (LEAF_BLOCKS.has(name) && !hasBlockDescendant(el)) {
        this.builder = new TextBuilder();
        this.builderType = this.blockTypeFor(name);
        this.builderLang = lang && !sameLang(lang, this.bookLang) ? lang : undefined;
        this.visitChildren(el);
        this.flush();
      } else {
        this.visitChildren(el);
        this.flush();
      }
      return;
    }
    // Inline: marks.
    const b = (): TextBuilder => this.noteBuilder ?? this.ensureBuilder();
    const opened: { b: TextBuilder; m: OpenMark }[] = [];
    const open = (kind: Parameters<TextBuilder["openMark"]>[0], value?: string): void => {
      const tb = b();
      opened.push({ b: tb, m: tb.openMark(kind, value) });
    };
    if (name === "em" || name === "i" || name === "cite" || name === "dfn" || name === "var") open("emphasis");
    if (name === "strong" || name === "b") open("strong");
    const cls = el.attribs["class"] ?? "";
    const style = el.attribs["style"] ?? "";
    if (/\b(smallcaps|small-caps|sc)\b/i.test(cls) || /font-variant\s*:\s*small-caps/i.test(style)) open("smallcaps");
    if (lang && !sameLang(lang, this.bookLang)) open("lang", lang);
    this.visitChildren(el);
    for (const { b: tb, m } of opened.reverse()) tb.closeMark(m);
  }

  private isBacklink(a: Element): boolean {
    const r = resolveHref(this.path, a.attribs["href"] ?? "");
    return !!r?.fragment && this.noterefAnchors.has(`${r.path}#${r.fragment}`);
  }

  private blockTypeFor(name: string): BlockType {
    if (/^h[1-6]$/.test(name)) return "heading";
    const inHgroup = this.stack.some((e) => localName(e) === "hgroup");
    if (inHgroup) return "heading";
    if (this.stack.some((e) => localName(e) === "blockquote")) return "quote";
    return "paragraph";
  }

  private ensureBuilder(): TextBuilder {
    if (!this.builder) {
      this.builder = new TextBuilder();
      this.builderType = this.stack.some((e) => localName(e) === "blockquote") ? "quote" : "paragraph";
      this.builderLang = undefined;
    }
    return this.builder;
  }

  private text(data: string): void {
    if (this.noteBuilder) {
      this.noteBuilder.append(data);
      return;
    }
    if (!this.builder && !/\S/.test(data)) return;
    this.ensureBuilder().append(data);
  }

  private anchor(el: Element): void {
    const href = el.attribs["href"];
    const b = this.noteBuilder ?? this.ensureBuilder();
    let m: OpenMark | undefined;
    if (href) {
      if (/^(https?|mailto):/i.test(href)) {
        m = b.openMark("link", href.slice(0, 2000));
      } else {
        const r = resolveHref(this.path, href);
        if (r) {
          let target = r.fragment ? `${r.path}#${r.fragment}` : r.path;
          target = this.noteAlias.get(target) ?? target;
          const isRef = el.attribs["data-lore-noteref"] === "1" || semanticTypes(el).includes("noteref");
          m = b.openMark(isRef ? "noteref" : "link", "\u0000" + target);
        }
      }
    }
    this.visitChildren(el);
    if (m) b.closeMark(m);
  }

  private flush(): void {
    const b = this.builder;
    this.builder = undefined;
    if (!b || !b.hasText()) return;
    const { text, marks } = b.finish();
    const block: Omit<RawBlock, "key"> = { type: this.builderType, text, marks: marks.map(toRawMark), attrs: {} };
    if (this.builderLang) block.attrs.lang = this.builderLang;
    this.emit(block);
  }

  private emit(block: Omit<RawBlock, "key">, notes = false): RawBlock {
    if (!this.current) this.startSection(undefined, this.path);
    const key = `${this.path}#b${this.docBlocks++}`;
    const full: RawBlock = { key, ...block };
    for (const id of this.pendingIds) this.anchorBlock.set(id, key);
    this.pendingIds = [];
    const firstInDoc = !this.docFirstBlock.has(this.path);
    if (firstInDoc) this.docFirstBlock.set(this.path, key);
    const s = this.current!;
    if (s.blocks.length === 0 && !s.signals.types.length) {
      s.signals.types = this.stack.map((e) => semanticTypes(e)).reverse();
      // The section's own levels, innermost first, out to its own sectioning element (a wrapper around the
      // heading can leave the innermost list empty). Outer sections and the body describe what contains
      // it, not the section: chapters inside a work marked as an essay are not each an essay.
      const own: string[] = [];
      for (const e of [...this.stack].reverse()) {
        const name = localName(e);
        if (name === "body" || name === "html") break;
        own.push(...semanticTypes(e));
        if (name === "section" || name === "article") break;
      }
      s.signals.ownTypes = [...new Set(own)];
      // The guide's type for a file applies to a section that starts with that file, as the outermost type.
      const guide = firstInDoc ? this.guideTypes.get(this.path) : undefined;
      if (guide) s.signals.types.push([guide]);
      s.isNotes =
        s.signals.types.some((l) => l.some((t) => t === "endnotes" || t === "footnotes" || t === "rearnotes")) ||
        /^(notes|endnotes|footnotes)$/i.test(s.title ?? "");
      if (this.backStarted) s.signals.landmark = "back";
      else if (this.landmarkBody) s.signals.landmark = this.bodyStarted ? "body" : "front";
    }
    if (notes && !s.isNotes) {
      const list = this.movedNotes.get(s.key) ?? [];
      list.push(full);
      this.movedNotes.set(s.key, list);
    } else {
      s.blocks.push(full);
    }
    return full;
  }

  private note(el: Element): void {
    this.flush();
    this.noteBuilder = new TextBuilder();
    this.noteLabel = undefined;
    this.visitChildren(el);
    const b = this.noteBuilder;
    const label = this.noteLabel;
    this.noteBuilder = undefined;
    this.noteLabel = undefined;
    if (!b.hasText()) return;
    const { text, marks } = b.finish();
    const attrs: RawBlock["attrs"] = { note: label ? { label, refs: [] } : { refs: [] } };
    this.emit({ type: "note", text, marks: marks.map(toRawMark), attrs }, true);
  }

  private figure(imgs: Element[], caption: Element | undefined): void {
    this.flush();
    let captionText = "";
    let captionMarks: RawBlock["marks"] = [];
    if (caption) {
      this.builder = new TextBuilder();
      this.visitChildren(caption);
      const r = this.builder.finish();
      this.builder = undefined;
      captionText = r.text;
      captionMarks = r.marks.map(toRawMark);
    }
    imgs.forEach((img, i) => {
      const src = attr(img, "src") ?? attr(img, "href") ?? "";
      const asset = this.image(src);
      const alt = normaliseText(attr(img, "alt") ?? "");
      if (!asset) return;
      const last = i === imgs.length - 1;
      const attrs: RawBlock["attrs"] = { figure: asset };
      if (alt) attrs.alt = alt;
      else this.warn("missing-alt-text", `An image has no alt text (${src}).`, this.current?.key);
      this.emit({ type: "figure", text: last ? captionText : "", marks: last ? captionMarks : [], attrs });
    });
  }

  private inlineSvg(el: Element): void {
    const image = findFirst(el, "image");
    if (image) {
      this.figure([image], undefined);
      return;
    }
    this.flush();
    const svg = sanitiseSvg(DomUtils.getOuterHTML(el, { xmlMode: true }));
    if (!svg.ok) {
      this.warn("dropped-svg", `An SVG drawing was dropped: ${svg.reason}.`, this.current?.key);
      return;
    }
    const r = sanitiseImage(Buffer.from(svg.text, "utf8"), this.limits);
    if (!r.ok) return;
    this.storeAsset(r.id, r.bytes, r.mediaType, `${this.path}#svg`, r.width, r.height);
    this.emit({ type: "figure", text: "", marks: [], attrs: { figure: r.id } });
  }

  private image(src: string): string | undefined {
    const r = resolveHref(this.path, src);
    if (!r || !src) {
      this.warn("dropped-image", "An image points outside the book and was dropped.", this.current?.key);
      return undefined;
    }
    const cached = this.imageCache.get(r.path);
    if (cached !== undefined) return cached ?? undefined;
    const bytes = guard(() => this.zip.read(r.path));
    if (!bytes) {
      this.warn("missing-asset", `An image is missing from the book: ${r.path}`, this.current?.key);
      this.imageCache.set(r.path, null);
      return undefined;
    }
    const s = sanitiseImage(bytes, this.limits);
    if (!s.ok) {
      const svg = r.path.toLowerCase().endsWith(".svg");
      this.warn(
        svg ? "dropped-svg" : "dropped-image",
        `An image was dropped (${r.path}): ${s.reason}.`,
        this.current?.key,
      );
      this.imageCache.set(r.path, null);
      return undefined;
    }
    this.storeAsset(s.id, s.bytes, s.mediaType, r.path, s.width, s.height);
    this.imageCache.set(r.path, s.id);
    return s.id;
  }

  private storeAsset(
    id: string,
    bytes: Buffer,
    mediaType: string,
    sourceRef: string,
    width?: number,
    height?: number,
  ): void {
    if (this.assetRecords.has(id)) return;
    this.assets.set(id, bytes);
    const a: RawAsset = { id, mediaType, size: bytes.length, role: "figure", sourceRef };
    if (width !== undefined) a.width = width;
    if (height !== undefined) a.height = height;
    this.assetRecords.set(id, a);
  }

  private table(el: Element): void {
    this.flush();
    if (isLayoutTable(el)) {
      // A table used for layout (a play's speeches in two columns): each row is a paragraph.
      for (const tr of findAll(el, "tr")) {
        this.builder = new TextBuilder();
        this.builderType = this.stack.some((e) => localName(e) === "blockquote") ? "quote" : "paragraph";
        this.builderLang = undefined;
        for (const cell of childElements(tr)) {
          if (this.builder.hasText()) this.builder.append(" ");
          this.visitChildren(cell);
        }
        this.flush();
      }
      return;
    }
    // Each cell is built on its own, then joined with one space; marks shift with their cell.
    let text = "";
    const marks: RawBlock["marks"] = [];
    const cells: { row: number; col: number; start: number; end: number; header?: boolean }[] = [];
    findAll(el, "tr").forEach((tr, row) => {
      childElements(tr)
        .filter((c) => localName(c) === "td" || localName(c) === "th")
        .forEach((cell, col) => {
          this.builder = new TextBuilder();
          this.visitChildren(cell);
          const r = this.builder.finish();
          this.builder = undefined;
          if (!r.text) return;
          const start = text ? text.length + 1 : 0;
          text = text ? `${text} ${r.text}` : r.text;
          for (const m of r.marks) marks.push(toRawMark({ ...m, start: m.start + start, end: m.end + start }));
          const c = { row, col, start, end: start + r.text.length };
          cells.push(localName(cell) === "th" ? { ...c, header: true } : c);
        });
    });
    if (text) this.emit({ type: "table", text, marks, attrs: { table: { cells } } });
  }

  // ---- Finish ----

  private finish(): Converted {
    // Generated notes sections, directly after the section their notes came from (LIB-13).
    const all: (RawSection & { signals: SectionSignals })[] = [];
    for (const s of this.sections) {
      all.push(s);
      const notes = this.movedNotes.get(s.key);
      if (notes?.length) {
        const key = `${s.key}#lore-notes`;
        const signals: SectionSignals = {
          types: [],
          blocks: notes,
          fixed: { role: "notes", confidence: 0.95, reason: "notes moved out of the section they appear in" },
        };
        all.push({
          key,
          sourceRef: key,
          title: "Notes",
          level: s.level,
          proposal: signals.fixed!,
          blocks: notes,
          signals,
        });
      }
    }
    const sections = all.filter((s) => {
      if (s.blocks.length > 0) return true;
      if (s.title) this.warn("empty-section", `The section "${s.title}" has no text and was left out.`, s.key);
      return false;
    });
    if (sections.length === 0) throw new ConversionError("empty-book", "The book has no text.");
    for (const s of sections) {
      s.signals.blocks = s.blocks;
      if (!s.title) {
        const h = s.blocks.find((b) => b.type === "heading");
        if (h) s.title = h.text.slice(0, 200);
      }
      if (s.title !== undefined) s.signals.title = s.title;
    }

    // Resolve internal links and note references to raw block keys.
    const notes = new Map<string, RawBlock>();
    for (const s of sections) for (const b of s.blocks) if (b.type === "note") notes.set(b.key, b);
    let unresolved = 0;
    for (const s of sections) {
      for (const b of s.blocks) {
        b.marks = b.marks.filter((m) => {
          if (!m.value?.startsWith("\u0000")) return true;
          const target = m.value.slice(1);
          const key = this.anchorBlock.get(target) ?? this.docFirstBlock.get(target);
          if (!key) {
            unresolved++;
            return false;
          }
          m.value = key;
          m.internal = true;
          if (m.kind === "noteref") {
            const note = notes.get(key);
            if (!note) m.kind = "link";
            else if (!note.attrs.note!.label) note.attrs.note!.label = b.text.slice(m.start, m.end);
          }
          return true;
        });
      }
    }
    if (unresolved > 0)
      this.warn("unresolved-link", `${unresolved} internal links point nowhere and were kept as text.`);

    const proposals = proposeRoles(sections.map((s) => s.signals));
    const raw: RawSection[] = sections.map((s, i) => {
      const out: RawSection = {
        key: s.key,
        sourceRef: s.sourceRef,
        level: s.level,
        proposal: proposals[i]!.proposal,
        blocks: s.blocks,
      };
      if (s.title !== undefined) out.title = s.title;
      // Every level from the section's own element out (a wrapper around its heading can leave the
      // innermost list empty), innermost first.
      const semantics = s.signals.ownTypes ?? [];
      if (semantics.length) out.semantics = [...semantics];
      if (proposals[i]!.preselectExclude) out.preselectExclude = proposals[i]!.preselectExclude!;
      return out;
    });
    if (this.metadata.language && !/^en\b/i.test(this.metadata.language)) {
      this.warn(
        "untested-language",
        `The book's language (${this.metadata.language}) is not tested for AI features yet.`,
      );
    }
    const cover = this.readCover();
    const book: RawBook = {
      format: "epub",
      converter: { ...CONVERTERS.epub },
      metadata: this.metadata,
      sections: raw,
      assets: [...this.assetRecords.values()].sort((a, b) => a.id.localeCompare(b.id)),
      warnings: this.warnings,
    };
    if (cover) book.cover = cover.raw;
    return cover ? { book, assets: this.assets, cover: cover.images } : { book, assets: this.assets };
  }
}

function isLayoutTable(table: Element): boolean {
  const rows = findAll(table, "tr");
  if (rows.some((tr) => childElements(tr).some((c) => semanticTypes(c).includes("persona")))) return true;
  if (rows.length < 8) return false;
  const cols = Math.max(...rows.map((tr) => childElements(tr).length));
  const chars = rows.reduce((n, tr) => n + textContent(tr).trim().length, 0) / rows.length;
  return cols <= 2 && chars > 60;
}

function toRawMark(m: {
  kind: RawBlock["marks"][number]["kind"];
  start: number;
  end: number;
  value?: string;
}): RawBlock["marks"][number] {
  return m.value === undefined
    ? { kind: m.kind, start: m.start, end: m.end }
    : { kind: m.kind, start: m.start, end: m.end, value: m.value };
}

const INLINE = new Set([
  "a",
  "span",
  "em",
  "i",
  "b",
  "strong",
  "sup",
  "sub",
  "small",
  "abbr",
  "cite",
  "q",
  "code",
  "u",
  "s",
  "mark",
  "time",
  "var",
  "dfn",
  "kbd",
  "samp",
  "bdi",
  "bdo",
  "ruby",
  "rt",
  "rp",
  "font",
  "big",
  "tt",
  "strike",
  "ins",
  "del",
  "wbr",
]);

function isInlineTag(el: Element): boolean {
  return INLINE.has(localName(el));
}

function sameLang(a: string, b: string): boolean {
  return a.split("-")[0]!.toLowerCase() === b.split("-")[0]!.toLowerCase();
}

function tocEntry(
  label: string,
  r: { path: string; fragment?: string },
  level: number,
  hasChildren: boolean,
): TocEntry {
  const e: TocEntry = { label, path: r.path, level, hasChildren };
  if (r.fragment) e.fragment = r.fragment;
  return e;
}

function isbnDigits(v: string): string {
  return v
    .replace(/^urn:isbn:/i, "")
    .replace(/[^0-9Xx]/g, "")
    .toUpperCase();
}

function identifierScheme(value: string, scheme: string | undefined): string {
  if (/^urn:isbn:/i.test(value) || scheme?.toLowerCase() === "isbn") return "isbn";
  const d = isbnDigits(value);
  if (
    (d.length === 13 && /^97[89]/.test(d)) ||
    (d.length === 10 && /^\d{9}[\dX]$/.test(d) && !/[a-z]/i.test(value.replace(/x$/i, "")))
  ) {
    if (/^[\d\s-]+[Xx]?$/.test(value)) return "isbn";
  }
  if (/^urn:uuid:/i.test(value)) return "uuid";
  if (/^https?:/i.test(value)) return "url";
  return (
    scheme?.toLowerCase() ?? (value.includes(":") ? value.split(":").slice(0, 2).join(":").toLowerCase() : "other")
  );
}

export type { SectionRole };
