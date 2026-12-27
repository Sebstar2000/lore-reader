// SPDX-License-Identifier: AGPL-3.0-only
// Book metadata (LIB-28 to LIB-31, LIB-28a): the shape readers edit, validation of edits, provenance per
// field, contributors as shared library records matched by normalised name, and the folded search text
// the library search matches (LIB-62). Metadata is never part of a content version (LIB-33).
import type { DatabaseSync } from "node:sqlite";
import { type Clock, type Ids, uuid7 } from "../determinism.ts";
import { problems, type ProblemError } from "../http/problem.ts";
import { isoDate } from "./opf-metadata.ts";
import type { ContributorRole, RawMetadata } from "./types.ts";
import { restricted, type Classification } from "../policy/classification.ts";

export const CONTRIBUTOR_ROLES: readonly ContributorRole[] = ["author", "translator", "editor", "illustrator"];

export interface ContributorInput {
  name: string;
  role: ContributorRole;
  sortName?: string;
}

export interface BookMetadata {
  title: string;
  subtitle: string | null;
  sortTitle: string;
  contributors: ContributorInput[];
  language: string | null;
  description: string | null;
  publisher: string | null;
  originalPublished: string | null;
  editionDate: string | null;
  editionNote: string | null;
  subjects: string[];
  series: { name: string; index: number | null } | null;
  identifiers: { scheme: string; value: string }[];
  workId: string | null;
}

export type MetadataField = keyof BookMetadata;
export type MetadataEdit = Partial<BookMetadata>;

/** Where a field's value came from (LIB-31). */
export interface FieldProvenance {
  kind: "source" | "importer" | "detected" | "edited";
  userId?: string;
  at?: string;
}
export type Provenance = Partial<Record<MetadataField, FieldProvenance>>;

const FIELDS: MetadataField[] = [
  "title",
  "subtitle",
  "sortTitle",
  "contributors",
  "language",
  "description",
  "publisher",
  "originalPublished",
  "editionDate",
  "editionNote",
  "subjects",
  "series",
  "identifiers",
  "workId",
];

const LIMITS = { short: 500, description: 5000, subjects: 50, contributors: 50, identifiers: 20 };

/** A title without a leading article, for sorting. */
export function sortTitleOf(title: string): string {
  return title.replace(/^(the|a|an)\s+/i, "").trim() || title;
}

/** "Mary Ann Evans" sorts as "Evans, Mary Ann"; a name already written with a comma is kept. */
export function sortNameOf(name: string): string {
  if (name.includes(",")) return name;
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return name.trim();
  return `${parts[parts.length - 1]}, ${parts.slice(0, -1).join(" ")}`;
}

/** Case- and diacritic-insensitive form for matching and search (LIB-30, LIB-62). */
export function fold(s: string): string {
  return s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
}

/** The name key contributors are matched by: folded, punctuation removed. */
export function nameKey(name: string): string {
  return fold(name)
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Metadata as converted from the source, before any edit. */
export function sourceMetadata(
  raw: RawMetadata,
  fallbackTitle: string,
): { meta: BookMetadata; provenance: Provenance } {
  const title = raw.title ?? fallbackTitle;
  const meta: BookMetadata = {
    title,
    subtitle: raw.subtitle ?? null,
    sortTitle: sortTitleOf(title),
    contributors: (raw.contributors ?? []).map((c) => ({ ...c })),
    language: raw.language ?? null,
    description: raw.description ?? null,
    publisher: raw.publisher ?? null,
    originalPublished: raw.originalPublished ?? null,
    editionDate: raw.editionDate ?? null,
    editionNote: null,
    subjects: raw.subjects ?? [],
    series: raw.series ? { name: raw.series.name, index: raw.series.index ?? null } : null,
    identifiers: raw.identifiers.map((i) => ({ ...i })),
    workId: null,
  };
  const provenance: Provenance = {};
  for (const f of FIELDS) {
    const v = meta[f];
    const empty = v === null || (Array.isArray(v) && v.length === 0);
    if (!empty) provenance[f] = { kind: f === "sortTitle" || (f === "title" && !raw.title) ? "detected" : "source" };
  }
  return { meta, provenance };
}

/** Apply an edit on top of metadata, marking each changed field as edited by the user (LIB-31). */
export function applyEdit(
  base: { meta: BookMetadata; provenance: Provenance },
  edit: MetadataEdit,
  userId: string,
  at: string,
): { meta: BookMetadata; provenance: Provenance } {
  const meta = { ...base.meta, ...edit };
  const provenance = { ...base.provenance };
  for (const f of Object.keys(edit) as MetadataField[]) provenance[f] = { kind: "edited", userId, at };
  // A title edit re-derives the sort title unless that was edited too.
  if (edit.title !== undefined && edit.sortTitle === undefined && provenance.sortTitle?.kind !== "edited") {
    meta.sortTitle = sortTitleOf(meta.title);
    provenance.sortTitle = { kind: "detected" };
  }
  return { meta, provenance };
}

/** Validate a metadata edit from a request. Unknown fields and bad values are validation errors. */
export function parseMetadataEdit(input: unknown, at = "metadata"): MetadataEdit {
  const bad = (p: string, code = "invalid"): ProblemError => problems.validation([{ path: `${at}.${p}`, code }]);
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw problems.validation([{ path: at, code: "invalid" }]);
  const e = input as Record<string, unknown>;
  const out: MetadataEdit = {};
  const text = (f: string, max: number, nullable: boolean): string | null | undefined => {
    const v = e[f];
    if (v === undefined) return undefined;
    if (v === null || (typeof v === "string" && v.trim() === "")) {
      if (!nullable) throw bad(f, "required");
      return null;
    }
    if (typeof v !== "string" || v.length > max) throw bad(f);
    return v.replace(/\s+/g, " ").trim();
  };
  for (const k of Object.keys(e)) if (!FIELDS.includes(k as MetadataField)) throw bad(k, "unknown");
  const title = text("title", LIMITS.short, false);
  if (title) out.title = title;
  const sortTitle = text("sortTitle", LIMITS.short, false);
  if (sortTitle) out.sortTitle = sortTitle;
  for (const f of ["subtitle", "publisher", "editionNote", "workId"] as const) {
    const v = text(f, LIMITS.short, true);
    if (v !== undefined) out[f] = v;
  }
  const description = e["description"];
  if (description !== undefined) {
    if (description !== null && (typeof description !== "string" || description.length > LIMITS.description))
      throw bad("description");
    out.description = typeof description === "string" && description.trim() ? description.trim() : null;
  }
  const language = text("language", 35, true);
  if (language !== undefined) {
    if (language !== null && !/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{1,8})*$/.test(language)) throw bad("language");
    out.language = language;
  }
  for (const f of ["originalPublished", "editionDate"] as const) {
    const v = text(f, 10, true);
    if (v === undefined) continue;
    if (v !== null && isoDate(v) !== v) throw bad(f);
    out[f] = v;
  }
  if (e["subjects"] !== undefined) {
    const s = e["subjects"];
    if (!Array.isArray(s) || s.length > LIMITS.subjects || s.some((x) => typeof x !== "string" || x.length > 200))
      throw bad("subjects");
    out.subjects = [...new Set((s as string[]).map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean))];
  }
  if (e["series"] !== undefined) {
    const s = e["series"];
    if (s === null) out.series = null;
    else {
      const o = s as Record<string, unknown>;
      if (!o || typeof o !== "object" || typeof o["name"] !== "string" || !o["name"].trim() || o["name"].length > 500)
        throw bad("series");
      const index = o["index"];
      if (index !== undefined && index !== null && (typeof index !== "number" || !Number.isFinite(index) || index < 0))
        throw bad("series.index");
      out.series = { name: o["name"].trim(), index: typeof index === "number" ? index : null };
    }
  }
  if (e["contributors"] !== undefined) {
    const c = e["contributors"];
    if (!Array.isArray(c) || c.length > LIMITS.contributors) throw bad("contributors");
    out.contributors = c.map((x, i) => {
      const o = x as Record<string, unknown>;
      if (!o || typeof o !== "object") throw bad(`contributors.${i}`);
      if (typeof o["name"] !== "string" || !o["name"].trim() || o["name"].length > 500)
        throw bad(`contributors.${i}.name`);
      if (!CONTRIBUTOR_ROLES.includes(o["role"] as ContributorRole)) throw bad(`contributors.${i}.role`);
      const r: ContributorInput = { name: o["name"].replace(/\s+/g, " ").trim(), role: o["role"] as ContributorRole };
      if (o["sortName"] !== undefined) {
        if (typeof o["sortName"] !== "string" || o["sortName"].length > 500) throw bad(`contributors.${i}.sortName`);
        if (o["sortName"].trim()) r.sortName = o["sortName"].trim();
      }
      return r;
    });
  }
  if (e["identifiers"] !== undefined) {
    const ids = e["identifiers"];
    if (!Array.isArray(ids) || ids.length > LIMITS.identifiers) throw bad("identifiers");
    out.identifiers = ids.map((x, i) => {
      const o = x as Record<string, unknown>;
      if (
        !o ||
        typeof o["scheme"] !== "string" ||
        typeof o["value"] !== "string" ||
        !/^[a-z0-9][a-z0-9:._-]{0,39}$/.test(o["scheme"]) ||
        !o["value"].trim() ||
        o["value"].length > 200
      )
        throw bad(`identifiers.${i}`);
      return { scheme: o["scheme"], value: o["value"].trim() };
    });
  }
  return out;
}

// ---- Persistence ----

/** Find or create the contributor record for a name (LIB-30). */
export function contributorFor(db: DatabaseSync, d: { clock: Clock; ids: Ids }, c: ContributorInput): string {
  const key = nameKey(c.name);
  const found = db.prepare(`SELECT id FROM contributors WHERE name_key = ?`).get(key) as { id: string } | undefined;
  if (found) return found.id;
  // A merged-away spelling is kept as an alternate name of the record it went into.
  const alt = db
    .prepare(`SELECT c.id FROM contributors c, json_each(c.alt_names) a WHERE a.value = ? LIMIT 1`)
    .get(key) as { id: string } | undefined;
  if (alt) return alt.id;
  const now = d.clock.now();
  const id = uuid7(d.ids, now);
  db.prepare(`INSERT INTO contributors (id, name, sort_name, name_key, created_at) VALUES (?, ?, ?, ?, ?)`).run(
    id,
    c.name,
    c.sortName ?? sortNameOf(c.name),
    key,
    now.toISOString(),
  );
  return id;
}

/** Write a book's metadata and contributors, and rebuild its search text. Run inside a transaction. */
export function writeMetadata(
  db: DatabaseSync,
  d: { clock: Clock; ids: Ids },
  bookId: string,
  meta: BookMetadata,
  provenance: Provenance,
): void {
  const now = d.clock.now().toISOString();
  db.prepare(
    `UPDATE books SET title = ?, subtitle = ?, sort_title = ?, language = ?, description = ?, publisher = ?,
       original_published = ?, edition_date = ?, edition_note = ?, subjects = ?, series_name = ?, series_index = ?,
       identifiers = ?, work_id = ?, provenance = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    meta.title,
    meta.subtitle,
    meta.sortTitle,
    meta.language,
    meta.description,
    meta.publisher,
    meta.originalPublished,
    meta.editionDate,
    meta.editionNote,
    JSON.stringify(meta.subjects),
    meta.series?.name ?? null,
    meta.series?.index ?? null,
    JSON.stringify(meta.identifiers),
    meta.workId,
    JSON.stringify(provenance),
    now,
    bookId,
  );
  const authorIds = (): string[] =>
    (
      db
        .prepare(`SELECT contributor_id AS id FROM book_contributors WHERE book_id = ? AND role = 'author'`)
        .all(bookId) as { id: string }[]
    ).map((x) => x.id);
  const authorsBefore = authorIds();
  db.prepare(`DELETE FROM book_contributors WHERE book_id = ?`).run(bookId);
  const ins = db.prepare(
    `INSERT OR IGNORE INTO book_contributors (book_id, contributor_id, role, ordinal) VALUES (?, ?, ?, ?)`,
  );
  meta.contributors.forEach((c, i) => ins.run(bookId, contributorFor(db, d, c), c.role, i));
  // An edited byline must not undo an admin's protection of the person it named (S2): the book keeps it when
  // they are no longer its author, whether they left or are now credited as something else.
  const authorsNow = authorIds();
  for (const id of authorsNow)
    db.prepare(`DELETE FROM book_author_holds WHERE book_id = ? AND contributor_id = ?`).run(bookId, id);
  for (const id of authorsBefore.filter((x) => !authorsNow.includes(x))) {
    const c = storedClassification(db, id);
    if (c && restricted(c))
      db.prepare(
        `INSERT OR REPLACE INTO book_author_holds (book_id, contributor_id, classification, held_at) VALUES (?, ?, ?, ?)`,
      ).run(bookId, id, JSON.stringify(c), now);
  }
  // A hold counts from the latest change of author, so a decision about the newest one made before it does not
  // lift the hold.
  if (authorsNow.length !== authorsBefore.length || authorsNow.some((x) => !authorsBefore.includes(x)))
    db.prepare(`UPDATE book_author_holds SET held_at = ? WHERE book_id = ?`).run(now, bookId);
  refreshSearchText(db, bookId);
}

/** What an admin recorded about a contributor, or null. */
export function storedClassification(db: DatabaseSync, contributorId: string): Classification | null {
  const r = db
    .prepare(
      `SELECT real_person AS realPerson, policy_role AS policyRole, also FROM contributor_classifications
       WHERE contributor_id = ?`,
    )
    .get(contributorId) as (Classification & { also: string }) | undefined;
  if (!r) return null;
  const also = JSON.parse(r.also as unknown as string) as NonNullable<Classification["also"]>;
  return { realPerson: r.realPerson, policyRole: r.policyRole, ...(also.length ? { also } : {}) };
}

/** Rebuild the folded search text of a book: title, subtitle, contributors and their alternate names, series, subjects. */
export function refreshSearchText(db: DatabaseSync, bookId: string): void {
  const b = db.prepare(`SELECT title, subtitle, series_name, subjects FROM books WHERE id = ?`).get(bookId) as
    { title: string | null; subtitle: string | null; series_name: string | null; subjects: string } | undefined;
  if (!b) return;
  const people = db
    .prepare(
      `SELECT c.name, c.alt_names FROM book_contributors bc JOIN contributors c ON c.id = bc.contributor_id WHERE bc.book_id = ?`,
    )
    .all(bookId) as { name: string; alt_names: string }[];
  const parts = [
    b.title ?? "",
    b.subtitle ?? "",
    b.series_name ?? "",
    ...(JSON.parse(b.subjects) as string[]),
    ...people.flatMap((p) => [p.name, ...(JSON.parse(p.alt_names) as string[])]),
  ];
  db.prepare(`UPDATE books SET search_text = ? WHERE id = ?`).run(fold(parts.filter(Boolean).join(" \u0001 ")), bookId);
}

/** Read a book's metadata and provenance back. */
export function readMetadata(db: DatabaseSync, bookId: string): { meta: BookMetadata; provenance: Provenance } {
  const b = db.prepare(`SELECT * FROM books WHERE id = ?`).get(bookId) as Record<string, unknown>;
  const contributors = db
    .prepare(
      `SELECT c.name, c.sort_name, bc.role FROM book_contributors bc JOIN contributors c ON c.id = bc.contributor_id
       WHERE bc.book_id = ? ORDER BY bc.ordinal`,
    )
    .all(bookId) as { name: string; sort_name: string; role: ContributorRole }[];
  const title = (b["title"] as string | null) ?? "";
  return {
    meta: {
      title,
      subtitle: b["subtitle"] as string | null,
      sortTitle: (b["sort_title"] as string | null) ?? sortTitleOf(title),
      contributors: contributors.map((c) => ({ name: c.name, role: c.role, sortName: c.sort_name })),
      language: b["language"] as string | null,
      description: b["description"] as string | null,
      publisher: b["publisher"] as string | null,
      originalPublished: b["original_published"] as string | null,
      editionDate: b["edition_date"] as string | null,
      editionNote: b["edition_note"] as string | null,
      subjects: JSON.parse(b["subjects"] as string) as string[],
      series: b["series_name"]
        ? { name: b["series_name"] as string, index: (b["series_index"] as number | null) ?? null }
        : null,
      identifiers: JSON.parse(b["identifiers"] as string) as BookMetadata["identifiers"],
      workId: b["work_id"] as string | null,
    },
    provenance: JSON.parse(b["provenance"] as string) as Provenance,
  };
}
