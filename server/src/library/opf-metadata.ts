// SPDX-License-Identifier: AGPL-3.0-only
// Book metadata from an EPUB package document (LIB-28, LIB-29): subtitle, contributors with roles,
// description (sanitised to plain text), publisher, subjects, dates and series, from Dublin Core, EPUB 3
// refinements and `belongs-to-collection`, EPUB 2 `opf:` attributes and Calibre's series metadata.
// Read only from the file; never fetched from an online service (LIB-35).
import { normaliseText } from "./normalise.ts";
import type { ContributorRole, RawMetadata } from "./types.ts";
import { attr, type Document, type Element, findAll, parseXhtml, textContent } from "./xml.ts";

/** MARC relator codes Lore keeps as library contributors; other codes (producers, transcribers) are left out. */
const RELATORS: Record<string, ContributorRole> = {
  aut: "author",
  trl: "translator",
  edt: "editor",
  ill: "illustrator",
};

export type OpfMetadata = Pick<
  RawMetadata,
  | "subtitle"
  | "contributors"
  | "description"
  | "publisher"
  | "originalPublished"
  | "editionDate"
  | "subjects"
  | "series"
>;

const MAX = { description: 5000, field: 500, subjects: 50, contributors: 50 };

function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n).trimEnd() : s;
}

/** The text of an HTML fragment, as plain text: markup and scripts never survive (LIB-28 "sanitised"). */
export function plainTextOf(html: string): string {
  const doc = parseXhtml(`<div>${html}</div>`);
  const out: string[] = [];
  const walk = (n: Document | Element): void => {
    for (const c of n.children) {
      if (c.type === "text") out.push((c as unknown as { data: string }).data);
      else if ("name" in c && "children" in c) {
        const name = (c as Element).name.toLowerCase();
        if (name === "script" || name === "style") continue;
        if (["p", "br", "div", "li"].includes(name)) out.push(" ");
        walk(c as Element);
      }
    }
  };
  walk(doc);
  return normaliseText(out.join(""));
}

/** A date as written, reduced to an ISO 8601 date or year prefix; anything else is dropped. */
export function isoDate(raw: string): string | undefined {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/.exec(raw.trim());
  if (!m) return undefined;
  return [m[1], m[2], m[3]].filter(Boolean).join("-");
}

export function readOpfMetadata(meta: Element | undefined): OpfMetadata {
  const out: OpfMetadata = {};
  if (!meta) return out;
  // EPUB 3 refinements: <meta refines="#id" property="...">value</meta>.
  const refines = new Map<string, Map<string, string>>();
  const metas = findAll(meta, "meta");
  for (const m of metas) {
    const target = attr(m, "refines");
    const prop = attr(m, "property");
    if (!target?.startsWith("#") || !prop) continue;
    const id = target.slice(1);
    if (!refines.has(id)) refines.set(id, new Map());
    const map = refines.get(id)!;
    if (!map.has(prop)) map.set(prop, normaliseText(textContent(m)));
  }
  const refined = (el: Element, prop: string): string | undefined => {
    const id = attr(el, "id");
    return id ? refines.get(id)?.get(prop) : undefined;
  };

  // Titles: a subtitle is a title refined as `subtitle`.
  for (const t of findAll(meta, "title")) {
    if (refined(t, "title-type") === "subtitle") {
      const s = normaliseText(textContent(t));
      if (s) out.subtitle = clip(s, MAX.field);
      break;
    }
  }

  const contributors: NonNullable<OpfMetadata["contributors"]> = [];
  const seen = new Set<string>();
  for (const el of [...findAll(meta, "creator"), ...findAll(meta, "contributor")]) {
    const name = clip(normaliseText(textContent(el)), MAX.field);
    if (!name) continue;
    const code = (refined(el, "role") ?? attr(el, "role") ?? "").trim().toLowerCase();
    const role: ContributorRole | undefined = code
      ? RELATORS[code]
      : el.name.toLowerCase().endsWith("creator")
        ? "author"
        : undefined;
    if (!role) continue;
    const key = `${role}|${name.toLowerCase()}`;
    if (seen.has(key) || contributors.length >= MAX.contributors) continue;
    seen.add(key);
    const fileAs = refined(el, "file-as") ?? attr(el, "file-as");
    contributors.push(fileAs ? { name, role, sortName: clip(normaliseText(fileAs), MAX.field) } : { name, role });
  }
  if (contributors.length) out.contributors = contributors;

  const description = findAll(meta, "description")
    .map((d) => plainTextOf(textContent(d)))
    .find(Boolean);
  if (description) out.description = clip(description, MAX.description);
  const publisher = findAll(meta, "publisher")
    .map((p) => normaliseText(textContent(p)))
    .find(Boolean);
  if (publisher) out.publisher = clip(publisher, MAX.field);

  const subjects = [
    ...new Set(
      findAll(meta, "subject")
        .map((s) => clip(normaliseText(textContent(s)), 200))
        .filter(Boolean),
    ),
  ];
  if (subjects.length) out.subjects = subjects.slice(0, MAX.subjects);

  // Dates: EPUB 2 names the event; an unnamed dc:date is the edition's publication date (EPUB 3).
  for (const d of findAll(meta, "date")) {
    const date = isoDate(textContent(d));
    if (!date) continue;
    const event = (attr(d, "event") ?? "").toLowerCase();
    if (event === "original-publication") out.originalPublished ??= date;
    else if (event === "" || event === "publication") out.editionDate ??= date;
  }

  // Series: EPUB 3 belongs-to-collection (type series, or untyped), else Calibre's meta.
  for (const m of metas) {
    if (attr(m, "property") !== "belongs-to-collection") continue;
    const name = normaliseText(textContent(m));
    const id = attr(m, "id");
    const type = id ? refines.get(id)?.get("collection-type") : undefined;
    if (!name || (type && type !== "series")) continue;
    const pos = id ? Number(refines.get(id)?.get("group-position")) : NaN;
    out.series = Number.isFinite(pos) ? { name: clip(name, MAX.field), index: pos } : { name: clip(name, MAX.field) };
    break;
  }
  if (!out.series) {
    const named = (n: string): string | undefined =>
      metas.find((m) => attr(m, "name") === n)?.attribs["content"]?.trim() || undefined;
    const name = named("calibre:series");
    if (name) {
      const idx = Number(named("calibre:series_index"));
      const series = normaliseText(name);
      out.series = Number.isFinite(idx)
        ? { name: clip(series, MAX.field), index: idx }
        : { name: clip(series, MAX.field) };
    }
  }
  return out;
}

/** The manifest id of the declared cover image: EPUB 3 `cover-image`, else EPUB 2 `<meta name="cover">`. */
export function coverItemId(
  meta: Element | undefined,
  manifest: Iterable<{ id: string; properties: string[]; mediaType: string }>,
): string | undefined {
  for (const item of manifest) if (item.properties.includes("cover-image")) return item.id;
  if (!meta) return undefined;
  for (const m of findAll(meta, "meta")) if (attr(m, "name") === "cover") return m.attribs["content"]?.trim();
  return undefined;
}
