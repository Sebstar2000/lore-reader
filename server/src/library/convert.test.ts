// SPDX-License-Identifier: AGPL-3.0-only
// Conversion to canonical text (LIB-1, LIB-2, LIB-9 to LIB-17; acceptance 1, 2, 3 and 12).
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { fixtureEpub, fixturesDir } from "../testing/library.ts";
import { buildEpub } from "../testing/zip.ts";
import { buildCanonical } from "./build.ts";
import { convertEpub } from "./epub.ts";
import { normaliseText, TextBuilder } from "./normalise.ts";
import { proposeRoles } from "./roles.ts";
import { convertTxt } from "./txt.ts";
import { emptyChoices, type RawBook } from "./types.ts";

const limits = { maxEntries: 10_000, maxTotalBytes: 1 << 30, maxRatio: 200, maxPixels: 40_000_000 };

/** Expected roles per fixture: counts by role, and the apparatus sections by title. */
const expected: Record<string, { roles: Record<string, number>; apparatus: string[]; notes: number }> = {
  "bacon-essays": {
    roles: { front: 4, body: 60 },
    apparatus: [
      "front:THE ESSAYS OR COUNSELS, CIVIL AND MORAL,",
      "front:OF FRANCIS Ld. VERULAM VISCOUNT ST. ALBANS",
      "front:Francis Bacon",
      "front:TO THE RIGHT HONORABLE MY VERY GOOD LORD THE DUKE OF BUCKINGHAM HIS GRACE, LORD HIGH ADMIRAL OF ENGLAND EXCELLENT LORD:",
    ],
    notes: 0,
  },
  "baum-oz-1": {
    roles: { front: 2, body: 24 },
    apparatus: ["front:Introduction", "front:The Wonderful Wizard of Oz"],
    notes: 0,
  },
  "baum-oz-2": {
    roles: { front: 3, body: 24 },
    apparatus: ["front:Author’s Note", "front:Dedication", "front:The Marvelous Land of Oz"],
    notes: 0,
  },
  "epictetus-long-discourses": {
    roles: { front: 3, part: 4, body: 95, notes: 1 },
    apparatus: [
      "front:Introduction",
      "front:Preface",
      "front:Discourses",
      "part:Book I",
      "part:Book II",
      "part:Book III",
      "part:Book IV",
      "notes:Endnotes",
    ],
    notes: 795,
  },
  "epictetus-long-short-works": {
    roles: { part: 3, body: 235, notes: 1 },
    apparatus: [
      "part:The Enchiridion",
      "part:Fragments of Disputed Authorship",
      "part:Some Fragments of Epictetus Omitted by Upton and by Meibomius",
      "notes:Endnotes",
    ],
    notes: 98,
  },
  "meditations-long": { roles: { body: 12, notes: 1 }, apparatus: ["notes:Endnotes"], notes: 122 },
  "rossetti-goblin-market": {
    roles: { front: 2, body: 144 },
    apparatus: ["front:CLXXXIV", "front:CONTENTS"],
    notes: 0,
  },
  "stevenson-jekyll-hyde": { roles: { body: 10 }, apparatus: [], notes: 0 },
  "wilde-earnest": {
    roles: { front: 3, body: 3 },
    apparatus: ["front:Dramatis Personae", "front:The Scenes of the Play", "front:The Importance of Being Earnest"],
    notes: 0,
  },
};

function build(raw: RawBook, identity = "test"): ReturnType<typeof buildCanonical> {
  return buildCanonical({ raw, choices: emptyChoices(), sourceIdentity: identity });
}

describe("EPUB conversion (LIB-1, LIB-12, LIB-13)", { tags: ["unit"] }, () => {
  const ids = readdirSync(path.join(fixturesDir, "books")).sort();
  it("covers every fixture", () => expect(ids).toEqual(Object.keys(expected).sort()));

  it.each(ids)("proposes the right section roles for %s and links its notes both ways", (id) => {
    const { book } = convertEpub(fixtureEpub(id), limits);
    const roles: Record<string, number> = {};
    for (const s of book.sections) roles[s.proposal.role] = (roles[s.proposal.role] ?? 0) + 1;
    expect(roles).toEqual(expected[id]!.roles);
    expect(book.sections.filter((s) => s.proposal.role !== "body").map((s) => `${s.proposal.role}:${s.title}`)).toEqual(
      expected[id]!.apparatus,
    );
    for (const s of book.sections) expect(s.proposal.reason).not.toBe("");

    const c = build(book);
    const notes = c.blocks.filter((b) => b.type === "note");
    expect(notes).toHaveLength(expected[id]!.notes);
    const byId = new Map(c.blocks.map((b) => [b.id, b]));
    const sectionRole = new Map(c.sections.map((s) => [s.id, s.role]));
    for (const n of notes) {
      expect(sectionRole.get(n.sectionId)).toBe("notes");
      expect(n.attrs.note!.refs.length).toBeGreaterThan(0);
      for (const ref of n.attrs.note!.refs) {
        expect(byId.get(ref)!.marks.some((m) => m.kind === "noteref" && m.value === n.id)).toBe(true);
      }
    }
    // No source markup survives (LIB-I1, LIB-11).
    for (const b of c.blocks) expect(b.text).not.toMatch(/<\/?[a-z][a-z0-9]*[\s>]/i);
  });

  it("moves footnotes in body text to a notes section right after it (LIB-13, LD2)", () => {
    const bytes = buildEpub({
      chapters: [
        {
          id: "c1",
          title: "One",
          body: `<p>A claim<a epub:type="noteref" href="#fn1">1</a> and more.</p><aside epub:type="footnote" id="fn1"><p>The note.</p></aside><p>After.</p>`,
        },
        { id: "c2", title: "Two", body: "<p>Next chapter.</p>" },
      ],
    });
    const c = build(convertEpub(bytes, limits).book);
    expect(c.sections.map((s) => `${s.role}:${s.title}`)).toEqual(["body:One", "notes:Notes", "body:Two"]);
    const note = c.blocks.find((b) => b.type === "note")!;
    expect(note.text).toBe("The note.");
    expect(note.attrs.note).toEqual({ label: "1", refs: [c.blocks.find((b) => b.text.startsWith("A claim"))!.id] });
  });

  it("keeps figures with captions, re-encodes images without metadata, warns on missing alt text (LIB-11, LIB-14)", () => {
    const png = new PNG({ width: 4, height: 3 });
    png.data.fill(200);
    const clean = PNG.sync.write(png);
    // A tEXt chunk with metadata, inserted before IEND.
    const text = Buffer.from("Author\0Someone");
    const chunk = Buffer.alloc(12 + text.length);
    chunk.writeUInt32BE(text.length, 0);
    chunk.write("tEXt", 4, "latin1");
    text.copy(chunk, 8);
    const withMeta = Buffer.concat([clean.subarray(0, clean.length - 12), chunk, clean.subarray(clean.length - 12)]);
    const bytes = buildEpub({
      chapters: [
        {
          id: "c1",
          title: "One",
          body: `<figure><img src="img.png" alt="A grey square"/><figcaption>Plate <i>one</i>.</figcaption></figure><p><img src="img.png"/></p><img src="evil.svg" alt="x"/><img src="ok.svg" alt="y"/>`,
        },
      ],
      extra: [
        { name: "OEBPS/img.png", data: withMeta },
        {
          name: "OEBPS/evil.svg",
          data: `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="1" height="1"/></svg>`,
        },
        {
          name: "OEBPS/ok.svg",
          data: `<svg xmlns="http://www.w3.org/2000/svg" onload="x()"><rect width="1" height="1" style="fill:red"/></svg>`,
        },
      ],
    });
    const { book, assets } = convertEpub(bytes, limits);
    const blocks = book.sections.flatMap((s) => s.blocks);
    const figures = blocks.filter((b) => b.type === "figure");
    expect(figures).toHaveLength(2);
    expect(figures[0]!.text).toBe("Plate one.");
    expect(figures[0]!.marks).toEqual([{ kind: "emphasis", start: 6, end: 9 }]);
    expect(figures[0]!.attrs.alt).toBe("A grey square");
    expect(figures[1]!.attrs.figure).toBe(figures[0]!.attrs.figure);
    const stored = assets.get(figures[0]!.attrs.figure!)!;
    expect(stored.includes(Buffer.from("tEXt"))).toBe(false);
    expect(PNG.sync.read(stored).width).toBe(4);
    expect(book.warnings.map((w) => w.code).sort()).toEqual(["dropped-svg", "dropped-svg", "missing-alt-text"]);
  });

  it("keeps inline semantics as marks and normalises text (LIB-10, LIB-15)", () => {
    const bytes = buildEpub({
      language: "en",
      chapters: [
        {
          id: "c1",
          title: "One",
          body: `<p>  Soft\u00ADhyphen  and\u200Bzero <em>em</em> <b>bold</b> <span class="smallcaps">sc</span> <i xml:lang="la">lingua</i><br/>next line <a href="https://example.org/x">web</a> <a href="c1.xhtml#t">here</a><span epub:type="pagebreak" title="12"/>.</p><p id="t">Target, with Café and a\u00A0no-break space.</p><script>alert(1)</script><p onclick="x()">Clicked.</p>`,
        },
      ],
    });
    const c = build(convertEpub(bytes, limits).book);
    const [b1, b2, b3] = c.blocks.filter((b) => b.type === "paragraph");
    expect(b1!.text).toBe("Softhyphen andzero em bold sc lingua next line web here.");
    const marks = Object.fromEntries(b1!.marks.map((m) => [m.kind, b1!.text.slice(m.start, m.end) || m.start]));
    expect(marks).toEqual({
      emphasis: "lingua",
      strong: "bold",
      smallcaps: "sc",
      lang: "lingua",
      linebreak: 37,
      link: "here",
      pagebreak: 55,
    });
    expect(b1!.marks.filter((m) => m.kind === "emphasis").map((m) => b1!.text.slice(m.start, m.end))).toEqual([
      "em",
      "lingua",
    ]);
    expect(b1!.marks.find((m) => m.kind === "link" && m.value?.startsWith("http"))!.value).toBe(
      "https://example.org/x",
    );
    expect(b1!.marks.find((m) => m.kind === "link" && !m.value?.startsWith("http"))!.value).toBe(b2!.id);
    expect(b1!.marks.find((m) => m.kind === "pagebreak")!.value).toBe("12");
    expect(b2!.text).toBe("Target, with Café and a no-break space.");
    expect(b3!.text).toBe("Clicked.");
    expect(c.blocks.some((b) => b.text.includes("alert"))).toBe(false);
  });

  it("is deterministic: same source and choices give the same ids and content version (LIB-16, acceptance 3)", () => {
    const a = build(convertEpub(fixtureEpub("meditations-long"), limits).book, "isbn:x|sha256:y");
    const b = build(convertEpub(fixtureEpub("meditations-long"), limits).book, "isbn:x|sha256:y");
    expect(b.contentVersion).toBe(a.contentVersion);
    expect(b.blocks.map((x) => x.id)).toEqual(a.blocks.map((x) => x.id));
    const other = build(convertEpub(fixtureEpub("meditations-long"), limits).book, "isbn:x|sha256:z");
    expect(other.contentVersion).not.toBe(a.contentVersion);
    // An identical block later in a section gets its own id through its occurrence index.
    const ids = new Set(a.blocks.map((x) => x.id));
    expect(ids.size).toBe(a.blocks.length);
  });

  it("converts a 150,000-word EPUB within the target (LIB-17)", () => {
    const sentence = "The keeper walked the length of the quay and counted every lamp twice before the tide. ";
    const chapters = Array.from({ length: 60 }, (_, i) => ({
      id: `c${i}`,
      title: `Chapter ${i + 1}`,
      body: Array.from(
        { length: 160 },
        (_, p) => `<p>${i}.${p} ${sentence.repeat(1)}<em>${p}</em> ${sentence}</p>`,
      ).join(""),
    }));
    const bytes = buildEpub({ chapters });
    const started = performance.now();
    const c = build(convertEpub(bytes, limits).book);
    const ms = performance.now() - started;
    expect(c.stats.words).toBeGreaterThanOrEqual(150_000);
    expect(ms).toBeLessThan(30_000);
  });
});

describe("plain text (LIB-2, acceptance 2)", { tags: ["unit"] }, () => {
  /** A fixture rendered as a hard-wrapped text file with chapter headings, as plain-text archives do. */
  function hardWrapped(id: string): Buffer {
    const c = build(convertEpub(fixtureEpub(id), limits).book);
    const out: string[] = [];
    for (const s of c.sections) {
      if (s.role !== "body") continue;
      out.push("", "", `CHAPTER ${s.ordinal}`, "");
      for (const b of c.blocks.filter((x) => x.sectionId === s.id && x.type !== "heading" && x.type !== "separator")) {
        let line = "";
        for (const w of b.text.split(" ")) {
          if (line && line.length + w.length + 1 > 70) {
            out.push(line);
            line = w;
          } else line = line ? `${line} ${w}` : w;
        }
        out.push(line, "");
      }
    }
    return Buffer.from(out.join("\r\n"), "utf8");
  }

  it("joins hard-wrapped lines and detects chapters", () => {
    const raw = convertTxt(hardWrapped("stevenson-jekyll-hyde"), "jekyll.txt");
    const body = raw.sections.filter((s) => s.proposal.role === "body");
    expect(body).toHaveLength(10);
    expect(raw.txt!.headings.every((h) => h.pattern === "chapter word")).toBe(true);
    expect(raw.txt!.wrapWidth).toBeLessThanOrEqual(70);
    const epub = build(convertEpub(fixtureEpub("stevenson-jekyll-hyde"), limits).book);
    const txt = build(raw);
    const paragraphs = (x: typeof txt): string[] =>
      x.blocks
        .filter(
          (b) =>
            b.type !== "heading" &&
            b.type !== "separator" &&
            x.sections.find((s) => s.id === b.sectionId)!.role === "body",
        )
        .map((b) => b.text);
    expect(paragraphs(txt)).toEqual(paragraphs(epub));
  });

  it("detects the encoding, falling back to Windows-1252 with a warning", () => {
    const latin = Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x20, 0x93, 0x71, 0x94, 0x0a]); // Café “q”
    const raw = convertTxt(latin, "x.txt");
    expect(raw.txt!.encoding).toBe("windows-1252");
    expect(raw.warnings.map((w) => w.code)).toEqual(["encoding-fallback"]);
    expect(raw.sections[0]!.blocks[0]!.text).toBe("Café “q”");
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Hello there.\n", "utf16le")]);
    expect(convertTxt(utf16, "y.txt").sections[0]!.blocks[0]!.text).toBe("Hello there.");
  });

  it("imports the synthetic story's chapters, keeping short lines as line breaks", () => {
    const raw = convertTxt(
      readFileSync(path.join(fixturesDir, "synthetic", "synthetic-story", "the-lamplighter-of-vessmoor.txt")),
      "story.txt",
    );
    expect(raw.metadata.title).toBe("THE LAMPLIGHTER OF VESSMOOR");
    expect(raw.sections.filter((s) => s.proposal.role === "body")).toHaveLength(8);
    const verse = convertTxt(
      Buffer.from(
        "A long enough line of ordinary prose that wraps at the usual width of text.\n\nShort one\nShort two\nShort three\n",
      ),
      "v.txt",
    );
    const b = verse.sections[0]!.blocks[1]!;
    expect(b.marks.filter((m) => m.kind === "linebreak")).toHaveLength(2);
  });
});

describe("normalisation (LIB-10)", { tags: ["unit"] }, () => {
  it("collapses whitespace, removes soft hyphens and zero-width spaces, keeps joiners, and maps marks", () => {
    expect(normaliseText("  a \t\n b­ c​ d ‍ e  ")).toBe("a b c d ‍ e");
    const tb = new TextBuilder();
    tb.append("  é");
    const m = tb.openMark("emphasis");
    tb.append("  word ");
    tb.closeMark(m);
    tb.append("end");
    expect(tb.finish()).toEqual({ text: "é word end", marks: [{ kind: "emphasis", start: 2, end: 6 }] });
  });
});

describe("EPUB 2 guide (LIB-12)", { tags: ["unit"] }, () => {
  it("takes section roles from the guide's types before titles and position", () => {
    const body = (t: string) => `<p>${t} The road ran on past the mill and over the hill to the harbour.</p>`.repeat(8);
    const bytes = buildEpub({
      chapters: [
        { id: "c1", title: "Chapter One", body: body("One.") },
        { id: "c2", title: "Chapter Two", body: body("Two.") },
        { id: "c3", title: "Remarks", body: body("Remarks.") },
        { id: "c4", title: "Chapter Three", body: body("Three.") },
      ],
      guide: [
        ["text", "c1"],
        ["preface", "c3"],
        ["colophon", "c4"],
      ],
    });
    const { book } = convertEpub(bytes, limits);
    expect(book.sections.map((s) => `${s.title}:${s.proposal.role}`)).toEqual([
      "Chapter One:body",
      "Chapter Two:body",
      "Remarks:front",
      "Chapter Three:back",
    ]);
  });
});

describe("licence preselection (LIB-24)", { tags: ["unit"] }, () => {
  const para = (key: string, text: string) => ({ key, type: "paragraph" as const, text, marks: [], attrs: {} });
  const filler = "The road ran on past the mill and over the hill to the harbour where the boats lay.";

  it("preselects a section that is the licence, not one that quotes a line of it", () => {
    const [licence, chapter] = proposeRoles([
      {
        title: "Colophon",
        types: [],
        blocks: [
          para("a", "*** START OF THE PROJECT GUTENBERG LICENSE ***"),
          para("b", "To protect the Project Gutenberg mission of promoting free distribution, you agree to the terms."),
          para("c", "Project Gutenberg volunteers and employees expend considerable effort."),
        ],
      },
      {
        title: "Chapter One",
        types: [],
        blocks: [
          para("d", filler),
          para("e", "She read aloud from the Full Project Gutenberg License at the back of the book."),
          para("f", filler),
          para("g", filler),
        ],
      },
    ]);
    expect(licence!.preselectExclude).toBe("the source's licence text");
    expect(chapter!.preselectExclude).toBeUndefined();
  });
});
