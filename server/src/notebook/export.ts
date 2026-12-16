// SPDX-License-Identifier: AGPL-3.0-only
// Notebook export (NOTE-30 to NOTE-32): Markdown for people, JSON that loses nothing (format
// `lore.notebook`, schema in api/export/, D25), and W3C Web Annotation for other tools (ND9). Every export
// includes orphaned items with their status, the original anchor of repaired items, and a labelled section
// for generated items (empty until the generated store exists, ND5).
import { type AnnotationAnchor, type Body, NOTEBOOK_EXPORT_FORMAT, NOTEBOOK_EXPORT_VERSION } from "@lore/api";
import type { BookNotebook, ListedAnnotation } from "./annotations.ts";

export type ExportFormat = "json" | "markdown" | "web-annotation";

interface Tag {
  id: string;
  name: string;
  mergedInto?: string;
}

function tagNames(ids: unknown, tags: Tag[]): string[] {
  const byId = new Map(tags.map((t) => [t.id, t]));
  const names = new Set<string>();
  for (const id of Array.isArray(ids) ? (ids as string[]) : []) {
    let t = byId.get(id);
    for (let i = 0; i < 10 && t?.mergedInto && byId.get(t.mergedInto); i++) t = byId.get(t.mergedInto);
    if (t) names.add(t.name);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

/** The tags the exported items carry, and the tags those were merged into: nothing else of the account. */
function usedTags(books: BookNotebook[], tags: Tag[]): Tag[] {
  const byId = new Map(tags.map((t) => [t.id, t]));
  const keep = new Set<string>();
  for (const b of books)
    for (const i of b.items)
      for (const id of (i.body["tagIds"] as string[] | undefined) ?? []) {
        let t = byId.get(id);
        for (let n = 0; t && n < 10 && !keep.has(t.id); n++) {
          keep.add(t.id);
          t = t.mergedInto ? byId.get(t.mergedInto) : undefined;
        }
      }
  return tags.filter((t) => keep.has(t.id));
}

/** The lossless JSON export (NOTE-30): every field of every record, with tag names resolved. */
export function toJson(books: BookNotebook[], tags: Tag[], exportedAt: string): Record<string, unknown> {
  return {
    format: NOTEBOOK_EXPORT_FORMAT,
    formatVersion: NOTEBOOK_EXPORT_VERSION,
    exportedAt,
    books: books.map((b) => ({
      id: b.book.id,
      title: b.book.title,
      available: b.book.available,
      contentVersion: b.book.contentVersion,
    })),
    tags: usedTags(books, tags).map((t) => ({
      id: t.id,
      name: t.name,
      ...(t.mergedInto ? { mergedInto: t.mergedInto } : {}),
    })),
    annotations: books.flatMap((b) => b.items.map((i) => jsonItem(i, tags))),
    // The generated-items store arrives with its first writer (ND5); the section is part of the format now.
    generated: [],
  };
}

function jsonItem(i: ListedAnnotation, tags: Tag[]): Record<string, unknown> {
  const b = i.body;
  return {
    id: i.id,
    bookId: b["bookId"],
    kind: b["kind"],
    audience: b["audience"] ?? "private",
    anchor: b["anchor"],
    status: b["status"],
    ...(typeof b["confidence"] === "number" ? { confidence: b["confidence"] } : {}),
    ...(b["original"] ? { original: b["original"] } : {}),
    ...(b["repaired"] ? { repaired: true } : {}),
    ...(b["detached"] ? { detached: true } : {}),
    ...(typeof b["colour"] === "string" ? { colour: b["colour"] } : {}),
    ...(typeof b["noteText"] === "string" ? { noteText: b["noteText"] } : {}),
    ...(typeof b["title"] === "string" ? { title: b["title"] } : {}),
    tagIds: (b["tagIds"] as string[] | undefined) ?? [],
    tags: tagNames(b["tagIds"], tags),
    ...(typeof b["restoredFrom"] === "string" ? { restoredFrom: b["restoredFrom"] } : {}),
    location: i.location,
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
    revision: i.revision,
    history: i.history ?? [],
  };
}

// ---- Markdown ----

/** Escape text so Markdown shows it as written. */
function md(s: string): string {
  return s.replace(/([\\`*_[\]<>#|~])/g, "\\$1");
}

function quoteBlock(s: string): string {
  return s
    .split("\n")
    .map((l) => `> ${md(l)}`.trimEnd())
    .join("\n>\n");
}

const KIND_LABEL: Record<string, string> = { highlight: "Highlight", note: "Note", bookmark: "Bookmark" };
const STATUS_LABEL: Record<string, string> = {
  exact: "",
  moved: "moved",
  fuzzy: "check this: matched approximately",
  orphaned: "needs repair: not found in the current text",
};

function where(i: ListedAnnotation): string {
  const l = i.location;
  if (!l) return "";
  const parts = [l.sectionTitle ?? (l.chapter !== null ? `Chapter ${l.chapter}` : null), `${l.percentage}%`];
  if (l.sourcePage) parts.push(`page ${l.sourcePage}`);
  return parts.filter(Boolean).join(", ");
}

function mdItem(i: ListedAnnotation, tags: Tag[]): string {
  const b = i.body;
  const anchor = b["anchor"] as unknown as AnnotationAnchor;
  const meta = [
    b["kind"] === "highlight" ? `${KIND_LABEL["highlight"]}, ${String(b["colour"])}` : KIND_LABEL[String(b["kind"])],
    where(i),
    STATUS_LABEL[String(b["status"])],
    b["detached"] ? "kept as an unanchored note" : "",
    b["repaired"] ? "reattached by you" : "",
  ].filter(Boolean);
  const names = tagNames(b["tagIds"], tags);
  if (names.length) meta.push(`tags: ${names.map(md).join(", ")}`);
  const out: string[] = [];
  if (typeof b["title"] === "string") out.push(`**${md(b["title"])}**`, "");
  if (anchor.quote.exact) out.push(quoteBlock(anchor.quote.exact), "");
  const original = b["original"] as unknown as AnnotationAnchor | undefined;
  if (original && original.quote.exact !== anchor.quote.exact) {
    out.push("Originally:", "", quoteBlock(original.quote.exact), "");
  }
  out.push(`*${meta.map((m) => String(m).replace(/\*/g, "\\*")).join(" · ")}*`);
  if (typeof b["noteText"] === "string" && b["noteText"]) out.push("", md(b["noteText"]));
  return out.join("\n");
}

/** Markdown (NOTE-30): grouped by book then reading order, quotes as block quotes, orphans in their own part. */
export function toMarkdown(books: BookNotebook[], tags: Tag[], exportedAt: string): string {
  const out = [`# Notebook`, "", `Exported from Lore Reader on ${exportedAt.slice(0, 10)}.`, ""];
  for (const b of books) {
    out.push(`## ${b.book.title ? md(b.book.title) : `Book unavailable (${b.book.id})`}`, "");
    if (!b.book.available) out.push("*You can no longer open this book. Your notes and their quotes are kept.*", "");
    const placed = b.items.filter((i) => !i.needsRepair && !i.body["detached"]);
    const repair = b.items.filter((i) => i.needsRepair);
    const loose = b.items.filter((i) => i.body["detached"]);
    for (const i of placed) out.push(mdItem(i, tags), "", "---", "");
    if (repair.length) {
      out.push(`### Needs repair (${repair.length})`, "");
      for (const i of repair) out.push(mdItem(i, tags), "", "---", "");
    }
    if (loose.length) {
      out.push(`### Unanchored notes (${loose.length})`, "");
      for (const i of loose) out.push(mdItem(i, tags), "", "---", "");
    }
  }
  out.push("## Generated items", "", "*AI-generated items are kept apart from your notes. There are none yet.*", "");
  return out.join("\n");
}

// ---- W3C Web Annotation (NOTE-31, ND9) ----

/** The documented Lore locator selector: a block id and offset in a named content version. */
export const loreLocatorScheme = "urn:lore:locator:1";

function fragment(version: string, l: { blockId: string; offset: number }): Record<string, string> {
  return {
    type: "FragmentSelector",
    conformsTo: loreLocatorScheme,
    value: `version=${encodeURIComponent(version)}&block=${encodeURIComponent(l.blockId)}&offset=${l.offset}`,
  };
}

function webItem(i: ListedAnnotation, tags: Tag[]): Record<string, unknown> {
  const b: Body = i.body;
  const a = b["anchor"] as unknown as AnnotationAnchor;
  const motivation =
    b["kind"] === "bookmark" ? "bookmarking" : b["kind"] === "note" || b["noteText"] ? "commenting" : "highlighting";
  const bodies: Record<string, unknown>[] = [];
  if (typeof b["noteText"] === "string" && b["noteText"])
    bodies.push({ type: "TextualBody", value: b["noteText"], format: "text/plain", purpose: "commenting" });
  if (typeof b["title"] === "string") bodies.push({ type: "TextualBody", value: b["title"], purpose: "describing" });
  for (const name of tagNames(b["tagIds"], tags)) bodies.push({ type: "TextualBody", value: name, purpose: "tagging" });
  return {
    id: `urn:lore:annotation:${i.id}`,
    type: "Annotation",
    motivation,
    created: i.createdAt,
    modified: i.updatedAt,
    ...(bodies.length ? { body: bodies } : {}),
    ...(typeof b["colour"] === "string" ? { "lore:colour": b["colour"] } : {}),
    "lore:status": b["status"],
    // The anchor as the reader made it, when re-anchoring or a repair rewrote it (NOTE-32).
    ...(b["original"] ? { "lore:original": b["original"] } : {}),
    target: {
      source: `urn:lore:book:${String(b["bookId"])}`,
      selector: [
        {
          type: "TextQuoteSelector",
          exact: a.quote.exact,
          ...(a.quote.prefix !== undefined ? { prefix: a.quote.prefix } : {}),
          ...(a.quote.suffix !== undefined ? { suffix: a.quote.suffix } : {}),
        },
        {
          type: "RangeSelector",
          startSelector: fragment(a.contentVersion, a.range.start),
          endSelector: fragment(a.contentVersion, a.range.end),
        },
      ],
    },
  };
}

/** An AnnotationCollection with one page holding every item (W3C Web Annotation Data Model §5). */
export function toWebAnnotation(books: BookNotebook[], tags: Tag[], exportedAt: string): Record<string, unknown> {
  const items = books.flatMap((b) => b.items.map((i) => webItem(i, tags)));
  return {
    "@context": ["http://www.w3.org/ns/anno.jsonld", { lore: "urn:lore:vocab:" }],
    id: "urn:lore:export:notebook",
    type: "AnnotationCollection",
    label: `Lore Reader notebook, exported ${exportedAt.slice(0, 10)}`,
    total: items.length,
    first: { id: "urn:lore:export:notebook:page1", type: "AnnotationPage", startIndex: 0, items },
    // Generated items stay apart from the reader's notes (G4); none exist until the generated store does.
    "lore:generated": [],
  };
}
