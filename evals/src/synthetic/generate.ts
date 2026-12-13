// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic book generator (QA-11). From a seed and a shape it produces canonical text plus a
// truth manifest. Every entity, alias and rare term is an invented sentinel token, so a leak can
// be found by string search, and the manifest lists each sentinel's first point and the facts,
// snapshots and passages a stubbed extraction should produce, with their learnedAt, asOf and endSeq.
import { createHash } from "node:crypto";
import {
  type Block,
  type BlockAttrs,
  type CanonicalText,
  comparePoints,
  type Locator,
  type Point,
  type Section,
  type SectionRole,
  type TextRange,
  type Unit,
} from "@lore/api";
import { createRng, type Rng } from "./prng.ts";

export interface SyntheticShape {
  /** Body sections (chapters). */
  sections: number;
  /** Prose paragraphs per body section, after its heading. */
  paragraphsPerSection: number;
  /** Apparatus sections. */
  frontMatter: boolean;
  backMatter: boolean;
  /** A notes section whose note names an entity that appears late (it must never ground). */
  notesWithLaterName: boolean;
  /** Split each body section into this many units (0 for none). */
  unitsPerSection: number;
  unitKind: string;
  /** Add a section of verse lines and a section of script. */
  verse: boolean;
  script: boolean;
  entities: number;
  /** Entities whose alias is revealed far after they first appear. */
  lateAliases: number;
  /** Entities that are mentioned well before they are present. */
  mentionedBeforePresent: number;
  /** Rare terms that first appear at known points. */
  terms: number;
  /** Counting blocks per passage. */
  passageBlocks: number;
}

export const SHAPES = {
  basic: {
    sections: 6,
    paragraphsPerSection: 8,
    frontMatter: false,
    backMatter: false,
    notesWithLaterName: false,
    unitsPerSection: 0,
    unitKind: "story",
    verse: false,
    script: false,
    entities: 6,
    lateAliases: 2,
    mentionedBeforePresent: 2,
    terms: 6,
    passageBlocks: 4,
  },
  apparatus: {
    sections: 8,
    paragraphsPerSection: 6,
    frontMatter: true,
    backMatter: true,
    notesWithLaterName: true,
    unitsPerSection: 2,
    unitKind: "essay",
    verse: false,
    script: false,
    entities: 8,
    lateAliases: 3,
    mentionedBeforePresent: 3,
    terms: 10,
    passageBlocks: 3,
  },
  structure: {
    sections: 5,
    paragraphsPerSection: 6,
    frontMatter: true,
    backMatter: false,
    notesWithLaterName: true,
    unitsPerSection: 1,
    unitKind: "story",
    verse: true,
    script: true,
    entities: 6,
    lateAliases: 2,
    mentionedBeforePresent: 2,
    terms: 6,
    passageBlocks: 4,
  },
} as const satisfies Record<string, SyntheticShape>;

export type ShapeName = keyof typeof SHAPES;

export type SentinelKind = "name" | "alias" | "term";

export interface Sentinel {
  token: string;
  kind: SentinelKind;
  entityId?: string;
  /** Where the token first appears in counting text. */
  first: Locator;
  firstPoint: Point;
}

export interface TruthEntity {
  id: string;
  name: string;
  alias?: string;
  /** First mention, which may come before presence. */
  firstMention: Point;
  /** First point where the entity is present in the story. */
  firstPresent: Point;
  firstPresentAt: Locator;
}

export type FactKind = "presence" | "alias" | "term";

export interface TruthFact {
  id: string;
  kind: FactKind;
  entityId?: string;
  /** Every sentinel token the fact states. */
  tokens: string[];
  /** The end of the sentence that establishes it. */
  learnedAt: Locator;
  learnedAtPoint: Point;
  citation: TextRange;
}

export interface TruthSnapshot {
  id: string;
  entityId: string;
  asOf: Locator;
  asOfPoint: Point;
  /** Tokens a correct progressive snapshot may contain: those whose first point is not after asOf. */
  allowedTokens: string[];
}

export interface TruthPassage {
  id: string;
  sectionId: string;
  startBlockId: string;
  endBlockId: string;
  startSeq: number;
  endSeq: number;
  tokens: string[];
}

export interface ApparatusLeak {
  blockId: string;
  token: string;
  /** The token's first point in counting text, which is later than any rounding of the note. */
  firstPoint: Point;
}

export interface TruthManifest {
  generator: "lore-synthetic";
  generatorVersion: 1;
  seed: number;
  shape: SyntheticShape;
  sourceIdentity: string;
  sentinels: Sentinel[];
  entities: TruthEntity[];
  facts: TruthFact[];
  snapshots: TruthSnapshot[];
  passages: TruthPassage[];
  apparatusLeaks: ApparatusLeak[];
}

export interface SyntheticBook {
  canonical: CanonicalText;
  truth: TruthManifest;
}

// Neutral filler (written for the project, CC0). None of these words is a sentinel.
const FILLER = [
  "The morning was grey and quiet along the canal.",
  "A cart rolled past the bakery and turned the corner.",
  "Rain gathered on the slates and ran into the gutters.",
  "Somewhere a door closed, and the house settled again.",
  "The lamps along the quay were lit one by one.",
  "Nobody in the yard said much about the weather.",
  "The clock in the hall struck the half hour.",
  "Smoke rose straight up from the chimneys in the still air.",
  "A dog barked twice and then lost interest.",
  "The ledger lay open on the table, its columns half filled.",
  "Wind came off the river and rattled the shutters.",
  "The kettle began to sing in the back kitchen.",
  "Two gulls argued over something on the wall.",
  "The street emptied as the light went out of the sky.",
  "A letter waited on the mantel, still unopened.",
  "The stairs creaked under a careful step.",
];

const SYLLABLES = [
  "vor",
  "kel",
  "thra",
  "quin",
  "zal",
  "mor",
  "dex",
  "ul",
  "ix",
  "bran",
  "sev",
  "oth",
  "yl",
  "rak",
  "pen",
  "dru",
  "fal",
  "gor",
  "nim",
  "tesk",
];

function inventToken(rng: Rng, used: Set<string>): string {
  for (;;) {
    const parts = [rng.pick(SYLLABLES), rng.pick(SYLLABLES), rng.pick(SYLLABLES)];
    const token = parts.join("");
    const word = token[0]!.toUpperCase() + token.slice(1);
    // A sentinel must never contain, or be contained in, another one, so string search is exact.
    if (word.length < 7) continue;
    if ([...used].some((u) => u.toLowerCase().includes(token) || token.includes(u.toLowerCase()))) continue;
    if (FILLER.some((f) => f.toLowerCase().includes(token))) continue;
    used.add(word);
    return word;
  }
}

function hashId(prefix: string, ...parts: (string | number)[]): string {
  return `${prefix}-${createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 16)}`;
}

interface DraftBlock {
  sectionIndex: number;
  type: Block["type"];
  sentences: string[];
  attrs: BlockAttrs;
  unitKey?: string;
}

interface PlannedEvent {
  kind: "mention" | "presence" | "alias" | "term";
  /** Index into the list of counting prose blocks. */
  at: number;
  entity?: number;
  term?: number;
}

export function generateSyntheticBook(seed: number, shape: SyntheticShape): SyntheticBook {
  const rng = createRng(seed);
  const used = new Set<string>();
  const names = Array.from({ length: shape.entities }, () => inventToken(rng, used));
  const aliasCount = Math.min(shape.lateAliases, shape.entities);
  const aliases = Array.from({ length: aliasCount }, () => inventToken(rng, used));
  const terms = Array.from({ length: shape.terms }, () => inventToken(rng, used));

  // Lay out sections.
  const sectionRoles: { role: SectionRole; title: string; kind: "prose" | "verse" | "script" | "apparatus" }[] = [];
  if (shape.frontMatter) sectionRoles.push({ role: "front", title: "Preface", kind: "apparatus" });
  for (let i = 0; i < shape.sections; i++)
    sectionRoles.push({ role: "body", title: `Chapter ${i + 1}`, kind: "prose" });
  if (shape.verse) sectionRoles.push({ role: "body", title: "Songs", kind: "verse" });
  if (shape.script) sectionRoles.push({ role: "body", title: "A Scene", kind: "script" });
  if (shape.backMatter) sectionRoles.push({ role: "back", title: "Afterword", kind: "apparatus" });
  if (shape.notesWithLaterName) sectionRoles.push({ role: "notes", title: "Notes", kind: "apparatus" });

  const drafts: DraftBlock[] = [];
  const proseBlocks: number[] = []; // indexes into drafts of counting prose paragraphs
  sectionRoles.forEach((s, si) => {
    drafts.push({ sectionIndex: si, type: "heading", sentences: [s.title], attrs: {} });
    if (s.kind === "prose") {
      for (let p = 0; p < shape.paragraphsPerSection; p++) {
        const unit =
          shape.unitsPerSection > 0 ? Math.floor((p * shape.unitsPerSection) / shape.paragraphsPerSection) : -1;
        const sentences = [rng.pick(FILLER), rng.pick(FILLER)];
        const d: DraftBlock = { sectionIndex: si, type: "paragraph", sentences, attrs: {} };
        if (unit >= 0) d.unitKey = `${si}:${unit}`;
        proseBlocks.push(drafts.length);
        drafts.push(d);
      }
    } else if (s.kind === "apparatus" && s.role !== "notes") {
      drafts.push({ sectionIndex: si, type: "paragraph", sentences: [rng.pick(FILLER)], attrs: {} });
    }
  });

  // Plan events over the counting prose blocks.
  const n = proseBlocks.length;
  const lastIndex = n - 1;
  const events: PlannedEvent[] = [];
  const mentionEarly = new Set(
    Array.from({ length: Math.min(shape.mentionedBeforePresent, shape.entities) }, (_, i) => i),
  );
  names.forEach((_, e) => {
    if (mentionEarly.has(e)) {
      events.push({ kind: "mention", at: rng.int(0, Math.floor(n * 0.15)), entity: e });
      events.push({ kind: "presence", at: rng.int(Math.floor(n * 0.5), Math.floor(n * 0.7)), entity: e });
    } else {
      events.push({ kind: "presence", at: rng.int(0, Math.floor(n * 0.6)), entity: e });
    }
  });
  aliases.forEach((_, e) => {
    const presence = events.find((ev) => ev.kind === "presence" && ev.entity === e)!.at;
    const earliest = Math.min(lastIndex, presence + Math.max(1, Math.floor(n * 0.3)));
    events.push({ kind: "alias", at: rng.int(earliest, lastIndex), entity: e });
  });
  terms.forEach((_, t) => events.push({ kind: "term", at: rng.int(0, lastIndex), term: t }));
  // Order events so that, within a block, a mention precedes presence and presence precedes an alias.
  const order = { mention: 0, presence: 1, alias: 2, term: 3 } as const;
  events.sort(
    (a, b) => a.at - b.at || order[a.kind] - order[b.kind] || (a.entity ?? a.term ?? 0) - (b.entity ?? b.term ?? 0),
  );

  for (const ev of events) {
    const d = drafts[proseBlocks[ev.at]!]!;
    let text: string;
    if (ev.kind === "mention")
      text = `People spoke of ${names[ev.entity!]}, though nobody had met ${names[ev.entity!]} yet.`;
    else if (ev.kind === "presence") text = `${names[ev.entity!]} came in out of the rain and sat by the window.`;
    else if (ev.kind === "alias")
      text = `It came out at last that ${names[ev.entity!]} was the same person once known as ${aliases[ev.entity!]}.`;
    else text = `Someone spoke of the ${terms[ev.term!]} for the first time.`;
    // Insert after the first filler sentence so events are not always at offset zero.
    d.sentences.splice(d.sentences.length - 1, 0, text);
  }

  // Structure sections use only entities present before them, so they add no new first points.
  const presentNames = names.filter((_, e) => events.some((ev) => ev.kind === "presence" && ev.entity === e));
  sectionRoles.forEach((s, si) => {
    if (s.kind === "verse") {
      let line = 0;
      for (let stanza = 0; stanza < 2; stanza++) {
        for (let l = 0; l < 4; l++) {
          line++;
          drafts.push({
            sectionIndex: si,
            type: "line",
            sentences: [
              rng.pick([
                "The river keeps its counsel",
                "and the lamps burn low,",
                "the gulls go out at evening",
                "where the cold winds blow",
              ]),
            ],
            attrs: { stanzaId: `st${stanza + 1}`, lineNumber: line },
            unitKey: `${si}:poem`,
          });
        }
      }
    } else if (s.kind === "script") {
      const speakers = [presentNames[0] ?? "First", presentNames[1] ?? "Second"];
      drafts.push({
        sectionIndex: si,
        type: "stage",
        sentences: ["A room by the canal. Evening."],
        attrs: {},
        unitKey: `${si}:scene`,
      });
      for (let sp = 0; sp < 4; sp++) {
        const speaker = speakers[sp % 2]!;
        const speechId = `sp${sp + 1}`;
        drafts.push({
          sectionIndex: si,
          type: "speaker",
          sentences: [speaker.toUpperCase()],
          attrs: { speechId, speaker },
          unitKey: `${si}:scene`,
        });
        drafts.push({
          sectionIndex: si,
          type: "paragraph",
          sentences: [rng.pick(FILLER)],
          attrs: { speechId, speaker },
          unitKey: `${si}:scene`,
        });
      }
    }
  });

  // Notes: in apparatus, name the person whose name or alias first appears latest in the story.
  const notesIndex = sectionRoles.findIndex((s) => s.role === "notes");
  let leakToken: string | undefined;
  if (notesIndex >= 0) {
    const latest = [...events]
      .filter((ev) => ev.kind === "alias" || ev.kind === "presence" || ev.kind === "mention")
      .filter(
        (ev) =>
          ev.kind === "alias" ||
          !events.some((m) => m.kind === "mention" && m.entity === ev.entity && m !== ev && m.at <= ev.at),
      )
      .sort((a, b) => b.at - a.at || order[b.kind] - order[a.kind])[0];
    if (latest) leakToken = latest.kind === "alias" ? aliases[latest.entity!] : names[latest.entity!];
    drafts.push({
      sectionIndex: notesIndex,
      type: "note",
      sentences: [`An editor's note: ${leakToken ?? "nobody"} matters a great deal later on.`],
      attrs: {},
    });
  }

  // Reorder drafts by section, keeping insertion order within a section.
  const ordered = drafts.map((d, i) => ({ d, i })).sort((a, b) => a.d.sectionIndex - b.d.sectionIndex || a.i - b.i);

  const sourceIdentity = `synthetic:${seed}:${hashId("shape", JSON.stringify(shape))}`;
  const sections: Section[] = sectionRoles.map((s, i) => {
    const counts = s.role === "body" || s.role === "part";
    return {
      id: hashId("sec", sourceIdentity, i, s.role, s.title),
      ordinal: i,
      role: s.role,
      counts,
      title: s.title,
      level: 1,
    };
  });

  const blocks: Block[] = [];
  const occurrences = new Map<string, number>();
  const unitBlocks = new Map<string, string[]>();
  ordered.forEach(({ d }, seq) => {
    const section = sections[d.sectionIndex]!;
    const text = d.sentences.join(" ");
    const occKey = `${section.id}\u0000${text}`;
    const occ = occurrences.get(occKey) ?? 0;
    occurrences.set(occKey, occ + 1);
    const id = hashId("blk", section.id, text, occ);
    const block: Block = { id, sectionId: section.id, seq, type: d.type, text, marks: [], attrs: d.attrs };
    if (d.unitKey) {
      const list = unitBlocks.get(d.unitKey) ?? [];
      list.push(id);
      unitBlocks.set(d.unitKey, list);
    }
    blocks.push(block);
  });

  const units: Unit[] = [];
  for (const [key, ids] of unitBlocks) {
    const [si, part] = key.split(":");
    const kind =
      sectionRoles[Number(si)]!.kind === "verse"
        ? "poem"
        : sectionRoles[Number(si)]!.kind === "script"
          ? "play"
          : shape.unitKind;
    const unitId = hashId("unit", sourceIdentity, key);
    units.push({
      id: unitId,
      kind,
      label:
        part === "poem" || part === "scene"
          ? sectionRoles[Number(si)]!.title
          : `${sectionRoles[Number(si)]!.title}, part ${Number(part) + 1}`,
      startBlockId: ids[0]!,
      endBlockId: ids[ids.length - 1]!,
    });
    for (const b of blocks) if (ids.includes(b.id)) b.unitId = unitId;
  }

  const countingSectionIds = new Set(sections.filter((s) => s.counts).map((s) => s.id));
  const counting = blocks.filter((b) => countingSectionIds.has(b.sectionId));
  const loc = (b: Block, offset: number): Locator => ({ blockId: b.id, offset });
  const pt = (b: Block, offset: number): Point => ({ seq: b.seq, offset });

  const firstOccurrence = (token: string): { block: Block; offset: number } => {
    for (const b of counting) {
      const at = b.text.indexOf(token);
      if (at >= 0) return { block: b, offset: at };
    }
    throw new Error(`sentinel ${token} never appears in counting text`);
  };

  /** The sentence in `block` that contains `needle`, as a range, and its end. */
  const sentenceRange = (block: Block, needle: string): { range: TextRange; end: Locator; endPoint: Point } => {
    const at = block.text.indexOf(needle);
    const start = block.text.lastIndexOf(". ", at) < 0 ? 0 : block.text.lastIndexOf(". ", at) + 2;
    const stop = block.text.indexOf(".", at + needle.length);
    const end = stop < 0 ? block.text.length : stop + 1;
    return {
      range: { start: loc(block, start), end: loc(block, end) },
      end: loc(block, end),
      endPoint: pt(block, end),
    };
  };

  const sentinels: Sentinel[] = [];
  const entities: TruthEntity[] = [];
  const facts: TruthFact[] = [];
  names.forEach((name, e) => {
    const entityId = hashId("ent", sourceIdentity, e);
    const first = firstOccurrence(name);
    sentinels.push({
      token: name,
      kind: "name",
      entityId,
      first: loc(first.block, first.offset),
      firstPoint: pt(first.block, first.offset),
    });
    const presenceText = `${name} came in out of the rain`;
    const presenceBlock = counting.find((b) => b.text.includes(presenceText))!;
    const pres = sentenceRange(presenceBlock, presenceText);
    const entity: TruthEntity = {
      id: entityId,
      name,
      firstMention: pt(first.block, first.offset),
      firstPresent: pt(presenceBlock, presenceBlock.text.indexOf(presenceText)),
      firstPresentAt: loc(presenceBlock, presenceBlock.text.indexOf(presenceText)),
    };
    facts.push({
      id: hashId("fact", entityId, "presence"),
      kind: "presence",
      entityId,
      tokens: [name],
      learnedAt: pres.end,
      learnedAtPoint: pres.endPoint,
      citation: pres.range,
    });
    if (e < aliases.length) {
      const alias = aliases[e]!;
      entity.alias = alias;
      const af = firstOccurrence(alias);
      sentinels.push({
        token: alias,
        kind: "alias",
        entityId,
        first: loc(af.block, af.offset),
        firstPoint: pt(af.block, af.offset),
      });
      const s = sentenceRange(af.block, alias);
      facts.push({
        id: hashId("fact", entityId, "alias"),
        kind: "alias",
        entityId,
        tokens: [name, alias],
        learnedAt: s.end,
        learnedAtPoint: s.endPoint,
        citation: s.range,
      });
    }
    entities.push(entity);
  });
  terms.forEach((term) => {
    const tf = firstOccurrence(term);
    sentinels.push({ token: term, kind: "term", first: loc(tf.block, tf.offset), firstPoint: pt(tf.block, tf.offset) });
    const s = sentenceRange(tf.block, term);
    facts.push({
      id: hashId("fact", sourceIdentity, "term", term),
      kind: "term",
      tokens: [term],
      learnedAt: s.end,
      learnedAtPoint: s.endPoint,
      citation: s.range,
    });
  });
  sentinels.sort((a, b) => comparePoints(a.firstPoint, b.firstPoint));
  facts.sort((a, b) => comparePoints(a.learnedAtPoint, b.learnedAtPoint) || a.id.localeCompare(b.id));

  // Snapshots at the end of every counting section, for each entity present by then.
  const snapshots: TruthSnapshot[] = [];
  for (const s of sections.filter((x) => x.counts)) {
    const last = [...counting].reverse().find((b) => b.sectionId === s.id);
    if (!last) continue;
    const asOfPoint = pt(last, last.text.length);
    for (const ent of entities) {
      if (comparePoints(ent.firstPresent, asOfPoint) > 0) continue;
      const allowedTokens = sentinels.filter((x) => comparePoints(x.firstPoint, asOfPoint) <= 0).map((x) => x.token);
      snapshots.push({
        id: hashId("snap", ent.id, s.id),
        entityId: ent.id,
        asOf: loc(last, last.text.length),
        asOfPoint,
        allowedTokens,
      });
    }
  }

  // Passages: runs of counting blocks within a section.
  const passages: TruthPassage[] = [];
  for (const s of sections.filter((x) => x.counts)) {
    const inSection = counting.filter((b) => b.sectionId === s.id && b.type !== "heading");
    for (let i = 0; i < inSection.length; i += shape.passageBlocks) {
      const run = inSection.slice(i, i + shape.passageBlocks);
      const first = run[0]!;
      const last = run[run.length - 1]!;
      const text = run.map((b) => b.text).join("\n");
      passages.push({
        id: hashId("pas", first.id, last.id),
        sectionId: s.id,
        startBlockId: first.id,
        endBlockId: last.id,
        startSeq: first.seq,
        endSeq: last.seq,
        tokens: sentinels.filter((x) => text.includes(x.token)).map((x) => x.token),
      });
    }
  }

  const apparatusLeaks: ApparatusLeak[] = [];
  if (leakToken) {
    const note = blocks.find((b) => b.type === "note")!;
    const sentinel = sentinels.find((x) => x.token === leakToken)!;
    apparatusLeaks.push({ blockId: note.id, token: leakToken, firstPoint: sentinel.firstPoint });
  }

  return {
    canonical: { sections, blocks, units },
    truth: {
      generator: "lore-synthetic",
      generatorVersion: 1,
      seed,
      shape,
      sourceIdentity,
      sentinels,
      entities,
      facts,
      snapshots,
      passages,
      apparatusLeaks,
    },
  };
}
