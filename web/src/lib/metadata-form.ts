// SPDX-License-Identifier: AGPL-3.0-only
// Reading the metadata form (MetadataFields.svelte) back into an edit. Only fields that changed are sent,
// so unchanged fields keep their provenance (LIB-31).
import type { BookMetadataFields, ContributorRole } from "#lib/types.ts";

export const text = (f: FormData, name: string): string => {
  const v = f.get(name);
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
};

type Current = BookMetadataFields & { contributors: { name: string; role: ContributorRole }[] };

/** The changed metadata fields, title included, as the API's MetadataEdit. */
export function metadataEdits(f: FormData, m: Current): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const title = text(f, "title");
  if (title && title !== m.title) out["title"] = title;
  const nullable = [
    "subtitle",
    "language",
    "publisher",
    "originalPublished",
    "editionDate",
    "editionNote",
    "workId",
  ] as const;
  for (const k of nullable) {
    const v = text(f, k) || null;
    if (v !== m[k]) out[k] = v;
  }
  const rawDescription = f.get("description");
  const description = (typeof rawDescription === "string" ? rawDescription : "").trim() || null;
  if (description !== (m.description ?? null)) out["description"] = description;
  const rawSubjects = f.get("subjects");
  const subjects = (typeof rawSubjects === "string" ? rawSubjects : "")
    .split(/\r?\n/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (subjects.join("\u0000") !== m.subjects.join("\u0000")) out["subjects"] = subjects;
  const seriesName = text(f, "seriesName");
  const seriesIndexRaw = text(f, "seriesIndex");
  const seriesIndex = seriesIndexRaw === "" ? null : Number(seriesIndexRaw);
  const series = seriesName ? { name: seriesName, index: Number.isFinite(seriesIndex) ? seriesIndex : null } : null;
  if (JSON.stringify(series) !== JSON.stringify(m.series)) out["series"] = series;
  const contributors: { name: string; role: string }[] = [];
  for (let i = 0; f.has(`contributorName${i}`); i++) {
    const name = text(f, `contributorName${i}`);
    if (name) contributors.push({ name, role: text(f, `contributorRole${i}`) || "author" });
  }
  const before = m.contributors.map((c) => ({ name: c.name, role: c.role }));
  if (JSON.stringify(contributors) !== JSON.stringify(before)) out["contributors"] = contributors;
  return out;
}
