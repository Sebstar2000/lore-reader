// SPDX-License-Identifier: AGPL-3.0-only
// Plain text to a RawBook (LIB-2). The encoding is found from a byte order mark, then UTF-8 validity,
// then a single-byte fallback (Windows-1252) with a warning. Hard-wrapped lines are joined into
// paragraphs at blank lines; short lines are kept as line breaks when a whole paragraph is made of them
// (verse, addresses). Headings are proposed from layout: chapter-like words, lone numerals, and short
// capitalised lines set apart by blank lines. Everything found is listed in the preflight report.
import { createHash } from "node:crypto";
import { ConversionError } from "./epub.ts";
import { normaliseText, TextBuilder } from "./normalise.ts";
import { isoDate } from "./opf-metadata.ts";
import { proposeRoles } from "./roles.ts";
import {
  type ContributorRole,
  CONVERTERS,
  type RawBlock,
  type RawBook,
  type RawSection,
  type TxtReport,
  type Warning,
} from "./types.ts";

export function decodeText(bytes: Uint8Array): { text: string; encoding: string; fallback: boolean } {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "utf-8", fallback: false };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le", fallback: false };
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf-16be", fallback: false };
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8", fallback: false };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows-1252", fallback: true };
  }
}

/** Plain text: no NUL bytes and mostly printable, in some encoding we can read. */
export function looksLikeText(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, 8192);
  if (sample[0] === 0xff && sample[1] === 0xfe) return true;
  if (sample[0] === 0xfe && sample[1] === 0xff) return true;
  let control = 0;
  for (const b of sample) {
    if (b === 0) return false;
    if (b < 9 || (b > 13 && b < 32)) control++;
  }
  return sample.length > 0 && control / sample.length < 0.01;
}

const NUMBER_WORDS =
  "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last";
const CHAPTER = new RegExp(
  `^(chapter|book|part|act|scene|canto|letter|stave|section|volume)\\s+([0-9]+|[ivxlcdm]+|${NUMBER_WORDS})\\b[.:]?(\\s.*)?$`,
  "i",
);
const PART = /^(part|book|volume)\b/i;
const NUMERAL = /^([ivxlcdm]+|[0-9]+)\.?$/i;

interface Para {
  lines: string[];
  /** Blank lines before it. */
  gap: number;
  lineNo: number;
}

export function convertTxt(bytes: Uint8Array, fileName: string): RawBook {
  const warnings: Warning[] = [];
  const { text, encoding, fallback } = decodeText(bytes);
  if (fallback) {
    warnings.push({
      code: "encoding-fallback",
      message: "The file is not valid UTF-8; it was read as Windows-1252. Check accented letters and quotation marks.",
    });
  }
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const paras: Para[] = [];
  let gap = 0;
  let cur: Para | undefined;
  lines.forEach((line, i) => {
    if (line.trim() === "") {
      if (cur) {
        paras.push(cur);
        cur = undefined;
      }
      gap++;
      return;
    }
    if (!cur) {
      cur = { lines: [], gap, lineNo: i + 1 };
      gap = 0;
    }
    cur.lines.push(line.replace(/\s+$/, ""));
  });
  if (cur) paras.push(cur);

  const lengths = paras.flatMap((p) => p.lines.map((l) => l.trim().length)).sort((a, b) => a - b);
  const wrapWidth = lengths.length ? lengths[Math.floor(lengths.length * 0.9)]! : 0;

  const headings: TxtReport["headings"] = [];
  const headingPattern = (p: Para, next: Para | undefined): string | undefined => {
    if (p.lines.length > 2) return undefined;
    const t = normaliseText(p.lines.join(" "));
    if (t.length > 80) return undefined;
    if (CHAPTER.test(t)) return "chapter word";
    if (NUMERAL.test(t)) return "numeral";
    const caps = /[A-Z]/.test(t) && t === t.toUpperCase() && !/[.,;]$/.test(t) && t.split(/\s+/).length <= 10;
    if (caps && (p.gap >= 2 || p === paras[0]) && (next?.gap ?? 0) >= 1) return "capitals set apart";
    return undefined;
  };

  // Title: a "Title:" line near the top, else the file name.
  let title: string | undefined;
  for (const p of paras.slice(0, 20)) {
    const m = /^title:\s*(.+)$/i.exec(p.lines[0]!.trim());
    if (m) {
      title = normaliseText(m[1]!);
      break;
    }
  }
  const first = paras[0];
  if (
    !title &&
    first &&
    first.lines.length === 1 &&
    first.lines[0]!.trim().length <= 80 &&
    headingPattern(first, paras[1])
  ) {
    title = normaliseText(first.lines[0]!);
  }
  title ??= normaliseText(fileName.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ")) || undefined;

  type Draft = { title?: string; level: number; blocks: RawBlock[]; startLine: number; part: boolean };
  const drafts: Draft[] = [];
  let section: Draft | undefined;
  let blockNo = 0;
  const anyPart = paras.some((p, i) => headingPattern(p, paras[i + 1]) && PART.test(p.lines[0]!.trim()));
  paras.forEach((p, i) => {
    const pattern = headingPattern(p, paras[i + 1]);
    if (pattern) {
      const t = normaliseText(p.lines.join(" "));
      headings.push({ text: t, pattern, line: p.lineNo });
      const isPart = PART.test(t) && pattern === "chapter word";
      section = { title: t, level: anyPart && !isPart ? 2 : 1, blocks: [], startLine: p.lineNo, part: isPart };
      drafts.push(section);
      section.blocks.push({ key: `L${p.lineNo}`, type: "heading", text: t, marks: [], attrs: {} });
      blockNo++;
      return;
    }
    if (!section) {
      section = { level: 1, blocks: [], startLine: p.lineNo, part: false };
      drafts.push(section);
    }
    const short = p.lines.length >= 2 && p.lines.every((l) => l.trim().length < wrapWidth * 0.6);
    const indented =
      p.lines.length >= 2 && p.lines.slice(1).every((l) => /^\s{2,}/.test(l)) && /^\s{2,}/.test(p.lines[0]!);
    const b = new TextBuilder();
    p.lines.forEach((l, j) => {
      if (j > 0) {
        if (short || indented) b.point("linebreak");
        b.append(" ");
      }
      b.append(l.trim());
    });
    const { text: t, marks } = b.finish();
    if (!t) return;
    const type = /^[*\s.·•-]+$/.test(t) && t.replace(/\s/g, "").length <= 12 ? "separator" : "paragraph";
    section.blocks.push({
      key: `L${p.lineNo}`,
      type,
      text: type === "separator" ? "" : t,
      marks: type === "separator" ? [] : marks,
      attrs: {},
    });
    blockNo++;
  });
  if (blockNo === 0) throw new ConversionError("empty-book", "The file has no text.");

  const proposals = proposeRoles(
    drafts.map((d, i) => ({
      ...(d.title !== undefined ? { title: d.title } : {}),
      types: d.part ? [["part"]] : [],
      blocks: d.blocks,
      ...(i === 0 && d.title === undefined && drafts.length > 1 ? { beforeToc: true } : {}),
      ...(d.part ? { hasChildren: true } : {}),
    })),
  );
  const sections: RawSection[] = drafts.map((d, i) => {
    const s: RawSection = {
      key: `L${d.startLine}`,
      sourceRef: `L${d.startLine}`,
      level: d.level,
      proposal: proposals[i]!.proposal,
      blocks: d.blocks,
    };
    if (d.title !== undefined) s.title = d.title;
    if (proposals[i]!.preselectExclude) s.preselectExclude = proposals[i]!.preselectExclude!;
    return s;
  });
  const txt: TxtReport = { encoding, wrapWidth, headings, paragraphs: blockNo - headings.length };
  const metadata: RawBook["metadata"] = { ...headerMetadata(paras.slice(0, 30)) };
  if (title) metadata.title = title;
  return {
    format: "txt",
    converter: { ...CONVERTERS.txt },
    metadata,
    sections,
    assets: [],
    warnings,
    txt,
  };
}

/**
 * Metadata from "Field: value" lines near the top of a plain-text file, as public-domain archives write
 * them (LIB-28): authors, translators, editors, illustrators, language, release date and an ebook number.
 */
function headerMetadata(paras: Para[]): RawBook["metadata"] {
  const out: RawBook["metadata"] = { identifiers: [] };
  const roles: Record<string, ContributorRole> = {
    author: "author",
    authors: "author",
    translator: "translator",
    "translated by": "translator",
    editor: "editor",
    "edited by": "editor",
    illustrator: "illustrator",
    "illustrated by": "illustrator",
  };
  const contributors: NonNullable<RawBook["metadata"]["contributors"]> = [];
  for (const p of paras) {
    for (const line of p.lines) {
      const m = /^\s*([A-Za-z][A-Za-z ]{1,20}):\s*(.+?)\s*$/.exec(line);
      const ebook = /\[e-?book #(\d{1,7})\]/i.exec(line);
      if (ebook && !out.identifiers.some((i) => i.scheme === "gutenberg")) {
        out.identifiers.push({ scheme: "gutenberg", value: ebook[1]! });
      }
      if (!m) continue;
      const field = m[1]!.toLowerCase().trim();
      const value = normaliseText(m[2]!).slice(0, 500);
      if (!value) continue;
      const role = roles[field];
      if (role) {
        for (const name of value.split(/\s*(?:;|\band\b|&)\s*/).filter(Boolean)) {
          if (contributors.length < 20) contributors.push({ name, role });
        }
      } else if (field === "language" && !out.language) {
        const lang = LANGUAGES[value.toLowerCase()];
        if (lang) out.language = lang;
      } else if (field === "release date" && !out.editionDate) {
        const d = /(\w+ \d{1,2}, \d{4}|\d{4})/.exec(value);
        const when = d && !/^\d{4}$/.test(d[1]!) ? new Date(`${d[1]} UTC`) : undefined;
        const parsed = !d
          ? undefined
          : when
            ? Number.isNaN(when.getTime())
              ? undefined
              : isoDate(when.toISOString())
            : d[1];
        if (parsed) out.editionDate = parsed;
      }
    }
  }
  if (contributors.length) out.contributors = contributors;
  const g = out.identifiers.find((i) => i.scheme === "gutenberg");
  if (g) out.strongestIdentifier = `gutenberg:${g.value}`;
  return out;
}

const LANGUAGES: Record<string, string> = { english: "en", french: "fr", german: "de", latin: "la", spanish: "es" };

export const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
