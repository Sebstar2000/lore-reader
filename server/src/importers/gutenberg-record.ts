// SPDX-License-Identifier: AGPL-3.0-only
// Book metadata from a Project Gutenberg catalogue record (the pgNNN.rdf file the adapter already fetches
// to check the rights statement). The EPUB's own package metadata misses what the source's page shows:
// the summary, translators and editors the file leaves out, and names in reading order (the generated
// files turn "Marcus Aurelius, Emperor of Rome" into "Emperor of Rome Marcus Aurelius"). The record is
// public-domain catalogue data, so nothing here touches the licence or trademark rules. Like the EPUB
// reader (LIB-28), it keeps only the roles aut, trl, edt and ill; the credits line (producers and
// transcribers) is left out.
import type { ContributorRole } from "../library/types.ts";
import { childElements, type Element, findAll, localName, parseXml, textContent } from "../library/xml.ts";

export interface RecordMetadata {
  contributors: { name: string; role: ContributorRole; sortName: string }[];
  /** The record's summary, kept with its "automatically generated summary" note where it has one. */
  description: string | null;
  /** Library of Congress subject headings. */
  subjects: string[];
  language: string | null;
}

const roleOf: Record<string, ContributorRole> = {
  creator: "author",
  aut: "author",
  trl: "translator",
  edt: "editor",
  ill: "illustrator",
};

/** Words that mark the part after the first comma as a title, not a given name. */
const TITLE =
  /^(emperor|empress|king|queen|pope|saint|st\.|lord|lady|sir|dame|duke|duchess|earl|prince|princess|baron|baroness|count|countess|marquis|marquess|viscount|bishop|archbishop|cardinal)\b|\bof\b/i;

const clean = (s: string): string => s.replace(/\s+/g, " ").trim();

/**
 * A catalogue name ("Last, First, suffix") in reading order: "Austen, Jane" is "Jane Austen", "King,
 * Martin Luther, Jr." is "Martin Luther King, Jr.", a lower-case rank ("Tolstoy, Leo, graf") is left off,
 * and a name whose second part is a title stays as written ("Marcus Aurelius, Emperor of Rome").
 * Parenthesised full forms ("Wells, H. G. (Herbert George)") are dropped.
 */
export function readingName(catalogueName: string): string {
  const name = clean(catalogueName.slice(0, 1000).replace(/\([^)]*\)/g, ""));
  const parts = name.split(/\s*,\s*/).filter(Boolean);
  if (parts.length < 2) return name;
  if (TITLE.test(parts[1]!)) return name;
  const suffixes = parts.slice(2).filter((p) => !/^\p{Ll}/u.test(p));
  return [`${parts[1]} ${parts[0]}`, ...suffixes].join(", ");
}

function values(parent: Element, name: string): string[] {
  return findAll(parent, name)
    .map((el) => {
      const v = findAll(el, "value")[0];
      return clean(textContent(v ?? el));
    })
    .filter(Boolean);
}

/** Parse a record; returns null if it is not a Gutenberg ebook record. */
export function parseGutenbergRecord(rdf: string): RecordMetadata | null {
  let ebook: Element | undefined;
  try {
    ebook = findAll(parseXml(rdf), "ebook")[0];
  } catch {
    return null;
  }
  if (!ebook) return null;
  const contributors: RecordMetadata["contributors"] = [];
  const seen = new Set<string>();
  for (const el of childElements(ebook)) {
    const role = roleOf[localName(el)];
    if (!role) continue;
    for (const agent of findAll(el, "agent")) {
      const raw = clean(textContent(findAll(agent, "name")[0] ?? agent));
      if (!raw || seen.has(`${role}:${raw}`)) continue;
      seen.add(`${role}:${raw}`);
      contributors.push({
        name: readingName(raw),
        role,
        sortName: clean(raw.slice(0, 1000).replace(/\([^)]*\)/g, "")),
      });
    }
  }
  const direct = (name: string): string | null => {
    const el = childElements(ebook).find((c) => localName(c) === name);
    const t = el ? clean(textContent(el)) : "";
    return t || null;
  };
  const summary = direct("marc520");
  const subjects = childElements(ebook)
    .filter((c) => localName(c) === "subject")
    .filter((c) => findAll(c, "memberof").some((m) => (m.attribs["rdf:resource"] ?? "").endsWith("/LCSH")))
    .flatMap((c) => values(c, "description"));
  const language = childElements(ebook)
    .filter((c) => localName(c) === "language")
    .flatMap((c) => values(c, "description"))[0];
  return {
    contributors,
    description: summary,
    subjects: [...new Set(subjects)],
    language: language ?? null,
  };
}
