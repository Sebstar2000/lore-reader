// SPDX-License-Identifier: MPL-2.0
// Speech units (audio §4, AUD-5 to AUD-11, AUD-41): the one bridge between spoken text and canonical text.
// A section's blocks become an ordered list of units; each holds the spoken text, a map from spoken words to
// canonical ranges, a cast role, a pause after it and hints. Device read-aloud (M26) speaks them through the
// platform's voices; generated narration will send the same units to a `tts` provider, so pronunciation
// fixes and facet rules apply to both. Normalisation never changes canonical text (AUD-I2), and pauses come
// only from unit values and hints, never from source whitespace (AUD-I5).
import type { Block, Locator, SectionRole, TextRange } from "./canonical.ts";
import { en, type SpokenRules } from "./speech-en.ts";

export { cardinal, ordinal, roman, year } from "./speech-en.ts";
export type { SpokenRules } from "./speech-en.ts";

/** Part of every speech hash (AUD-22): bump when the builder or a language module speaks differently. */
export const SPEECH_PIPELINE_VERSION = "1";

/** Named pauses and their lengths in milliseconds (AUD-10). */
export const PAUSES = { none: 0, short: 250, medium: 600, long: 1100 } as const;
export type PauseName = keyof typeof PAUSES;

/** The facet hint vocabulary for audio (AUD-10). Area code never branches on genre or facet names. */
export interface SpeechHints {
  pauseAfter?: PauseName | number;
  /** `narrator`, an entity id, `stage`, or `skip`. */
  role?: string;
  /** Speak with the next unit as one phrase, with no pause between. */
  joinNext?: boolean;
  /** A label spoken before the unit (not part of the canonical text, so it maps to nothing). */
  announce?: string;
  /** Expressive hints; carried for providers that support them, ignored by the rest. */
  prosody?: Record<string, string | number | boolean>;
}

/** One spoken word and the canonical text it stands for (AUD-6). Expansions map to their source token. */
export interface SpeechMapEntry {
  /** UTF-16 range in the unit's spoken text. */
  spokenStart: number;
  spokenLength: number;
  /** UTF-16 range in the block's canonical text. */
  offset: number;
  length: number;
}

export interface SpeechUnit {
  /** `<blockId>#<n>`, stable for the same blocks and options. */
  id: string;
  blockId: string;
  sectionId: string;
  seq: number;
  /** What is said. Never contains a newline (AUD-8). */
  text: string;
  map: SpeechMapEntry[];
  /** `narrator`, `stage` or an entity id. */
  role: string;
  pauseAfterMs: number;
  /** Spoken with the next unit as one phrase (enjambed verse, AUD-5). */
  joinNext: boolean;
  /** Sentence ranges in the spoken text, for sentence read-along and skipping (AUD-15). */
  sentences: { start: number; end: number }[];
  prosody?: Record<string, string | number | boolean>;
}

export interface SpeechOptions {
  /** The book's language (BCP 47); picks the normalisation rules (D07). Unknown languages are spoken as written. */
  language?: string | null;
  /** Speaker labels in a single-voice cast (AUD-9): `always` (default), `change` (only when the speaker changes), `never`. */
  speakers?: "always" | "change" | "never";
  /** Stage directions: read by the narrator (default) or skipped. */
  stage?: "narrator" | "skip";
  /** Speak figure captions (default true). */
  captions?: boolean;
  /** Per-book pronunciations (AUD-11): a word, case-insensitive, to the respelling spoken for it. */
  pronunciations?: Record<string, string>;
  /** Hints per block id, from facets (AUD-10). */
  hints?: Record<string, SpeechHints>;
  /** The words spoken for a skipped table, in the reader's language (AUD-9). */
  tableNote?: string;
}

/** Sections that are narrated (AUD-9); `notes` never are, `front` and `back` only when asked. */
export function narrated(role: SectionRole, apparatus = false): boolean {
  if (role === "notes") return false;
  return role === "body" || role === "part" || apparatus;
}

const RULES: Record<string, SpokenRules> = { en };

function rulesFor(language: string | null | undefined): SpokenRules | null {
  const primary = (language ?? "").toLowerCase().split("-")[0] ?? "";
  return RULES[primary] ?? null;
}

// A word token: a number (with separators, decimals, an ordinal ending or a currency sign), "i.e."/"e.g.",
// or letters with inner apostrophes and hyphens.
const TOKEN =
  /(?:i\.e|e\.g)(?=\.)|[£$€]?\d(?:[\d,.]*\d)?(?:st|nd|rd|th)?|[\p{L}\p{M}][\p{L}\p{M}\p{N}'’]*(?:[-‐][\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’]*)*/gu;

/** Spoken text and its map for one stretch of canonical text (AUD-6, AUD-7). */
function speak(
  text: string,
  skip: { start: number; end: number }[],
  rules: SpokenRules | null,
  heading: boolean,
  pronunciations: Map<string, string>,
): { text: string; map: SpeechMapEntry[] } {
  let out = "";
  const map: SpeechMapEntry[] = [];
  const skipped = (i: number): boolean => skip.some((r) => i >= r.start && i < r.end);
  // Skipped text splits tokens ("door³" is the word "door" and a skipped mark).
  const masked = text
    .split("")
    .map((c, i) => (skipped(i) ? "\u0000" : c))
    .join("");
  const tokens = [...masked.matchAll(TOKEN)];
  let pos = 0;
  /** Text between tokens: punctuation kept for the voice's phrasing, whitespace collapsed, skipped text dropped. */
  const between = (to: number): void => {
    for (let i = pos; i < to; i++) {
      if (skipped(i)) continue;
      const c = text[i]!;
      if (/\s/.test(c)) {
        if (out && !out.endsWith(" ")) out += " ";
      } else out += c;
    }
    pos = Math.max(pos, to);
  };
  let previous: string | undefined;
  for (let t = 0; t < tokens.length; t++) {
    const m = tokens[t]!;
    if (m.index < pos) continue;
    between(m.index);
    const token = m[0];
    let end = m.index + token.length;
    let spoken: string | null = pronunciations.get(token.toLowerCase()) ?? null;
    if (spoken === null && rules) {
      const next = tokens[t + 1]?.[0];
      // Offer the full stop to abbreviation rules; it is kept only if the rule takes it.
      if (text[end] === "." && !skipped(end)) {
        const r = rules.expand(`${token}.`, { heading, previous, next });
        if (r?.eatsStop) {
          spoken = r.spoken;
          end += 1;
        }
      }
      if (spoken === null) spoken = rules.expand(token, { heading, previous, next })?.spoken ?? null;
    }
    spoken ??= token;
    if (out && !/[\s([{“‘"'-]$/.test(out)) out += " ";
    map.push({ spokenStart: out.length, spokenLength: spoken.length, offset: m.index, length: token.length });
    out += spoken;
    pos = end;
    previous = token;
  }
  between(text.length);
  return { text: tidy(out, map), map };
}

/** Collapse doubled spaces and trim, moving map entries with the text. */
function tidy(text: string, map: SpeechMapEntry[]): string {
  let out = "";
  const shift: number[] = [];
  for (let i = 0; i < text.length; i++) {
    shift[i] = out.length;
    if (text[i] === " " && (out.endsWith(" ") || !out)) continue;
    out += text[i];
  }
  for (const e of map) e.spokenStart = shift[e.spokenStart] ?? e.spokenStart;
  return out.trimEnd();
}

/** Sentence ranges in spoken text (AUD-15): a full stop, question or exclamation mark, then a space. */
export function sentences(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let start = 0;
  const re = /[.!?…]+["'”’)\]]*\s+(?=[^\p{Ll}])/gu;
  for (const m of text.matchAll(re)) {
    const end = m.index + m[0].trimEnd().length;
    if (end > start) out.push({ start, end });
    start = m.index + m[0].length;
  }
  if (start < text.length && text.slice(start).trim()) out.push({ start, end: text.trimEnd().length });
  return out;
}

const pauseOf = (p: PauseName | number | undefined, fallback: number): number =>
  p === undefined ? fallback : typeof p === "number" ? Math.max(0, p) : PAUSES[p];

/** A line that runs on into the next without punctuation: no pause there (AUD-9). */
const runsOn = (text: string): boolean => !/[.,;:!?…—–\-)"'”’\]]$/.test(text.trimEnd());

/**
 * The speech units of a section's blocks, in reading order (AUD-5, AUD-9). Blocks of other sections may be
 * passed; units keep each block's section.
 */
export function speechUnits(blocks: readonly Block[], options: SpeechOptions = {}): SpeechUnit[] {
  const rules = rulesFor(options.language);
  const pronunciations = new Map(
    Object.entries(options.pronunciations ?? {}).map(([k, v]) => [k.toLowerCase(), v.replace(/\s+/g, " ").trim()]),
  );
  const units: SpeechUnit[] = [];
  let lastSpeaker: string | undefined;
  const ordered = [...blocks].sort((a, b) => a.seq - b.seq);
  for (let i = 0; i < ordered.length; i++) {
    const b = ordered[i]!;
    const next = ordered[i + 1];
    const hints = options.hints?.[b.id] ?? {};
    let role = "narrator";
    let pause: number = PAUSES.short;
    let joinNext = false;
    let source: { text: string; offset: number } | null = { text: b.text, offset: 0 };
    let note: string | null = null;
    switch (b.type) {
      case "heading":
        pause = PAUSES.medium;
        break;
      case "line": {
        const stanzaEnd = !next || next.type !== "line" || next.attrs.stanzaId !== b.attrs.stanzaId;
        if (stanzaEnd) pause = PAUSES.long;
        else if (runsOn(b.text)) {
          pause = PAUSES.none;
          joinNext = true;
        }
        break;
      }
      case "speaker": {
        const who = b.attrs.speaker ?? b.text;
        const mode = options.speakers ?? "always";
        if (mode === "never" || (mode === "change" && who === lastSpeaker)) source = null;
        lastSpeaker = who;
        break;
      }
      case "stage":
        if (options.stage === "skip") source = null;
        role = "stage";
        break;
      case "figure":
        // The caption is spoken if present; alt text is not (AUD-9). A caption kept in attrs has no canonical
        // range, so it is spoken unmapped.
        if (options.captions === false) source = null;
        else if (b.text.trim()) source = { text: b.text, offset: 0 };
        else if (b.attrs.caption) {
          source = null;
          note = b.attrs.caption;
        } else source = null;
        break;
      case "table":
        source = null;
        note = options.tableNote ?? null;
        break;
      case "note":
        source = null;
        break;
      case "separator": {
        // A long pause after whatever was spoken before.
        const prev = units.at(-1);
        if (prev) {
          prev.pauseAfterMs = Math.max(prev.pauseAfterMs, PAUSES.long);
          prev.joinNext = false;
        }
        source = null;
        break;
      }
      default:
        break;
    }
    if (hints.role === "skip") continue;
    if (hints.role) role = hints.role;
    pause = pauseOf(hints.pauseAfter, pause);
    if (hints.joinNext !== undefined) joinNext = hints.joinNext;
    if (joinNext) pause = 0;
    let text = "";
    let map: SpeechMapEntry[] = [];
    if (source) {
      const skip = b.marks.filter((m) => m.kind === "noteref").map((m) => ({ start: m.start, end: m.end }));
      const spoken = speak(source.text, skip, rules, b.type === "heading", pronunciations);
      text = spoken.text;
      map = spoken.map;
    } else if (note) {
      text = note.replace(/\s+/g, " ").trim();
    }
    if (hints.announce) {
      const label = `${hints.announce.replace(/\s+/g, " ").trim()}. `;
      for (const e of map) e.spokenStart += label.length;
      text = label + text;
    }
    if (!text) continue;
    units.push({
      id: `${b.id}#0`,
      blockId: b.id,
      sectionId: b.sectionId,
      seq: b.seq,
      text,
      map,
      role,
      pauseAfterMs: pause,
      joinNext,
      sentences: sentences(text),
      ...(hints.prosody ? { prosody: hints.prosody } : {}),
    });
  }
  // The last unit has nothing to join.
  const last = units.at(-1);
  if (last?.joinNext) last.joinNext = false;
  return units;
}

/** The canonical range a stretch of a unit's spoken text stands for, or null when it maps to nothing. */
export function spokenRange(unit: SpeechUnit, from: number, to: number): TextRange | null {
  const hit = unit.map.filter((e) => e.spokenStart < to && e.spokenStart + e.spokenLength > from);
  if (!hit.length) return null;
  const first = hit[0]!;
  const last = hit.at(-1)!;
  return {
    start: { blockId: unit.blockId, offset: first.offset },
    end: { blockId: unit.blockId, offset: last.offset + last.length },
  };
}

/**
 * The word at a spoken offset (a platform boundary callback's character index, AUD-42): the map entry that
 * contains it, else the last one started before it.
 */
export function spokenWord(unit: SpeechUnit, at: number): TextRange | null {
  let hit: SpeechMapEntry | undefined;
  for (const e of unit.map) {
    if (e.spokenStart > at) break;
    hit = e;
  }
  if (!hit) return null;
  return {
    start: { blockId: unit.blockId, offset: hit.offset },
    end: { blockId: unit.blockId, offset: hit.offset + hit.length },
  };
}

/** One thing to say: a sentence, or enjambed lines joined into one phrase (AUD-5, AUD-8). */
export interface Utterance {
  text: string;
  /** The stretches of units it speaks, with where each starts in `text`. */
  parts: { unit: number; from: number; to: number; at: number }[];
  /** Silence after it (AUD-8): a unit's pause after its last sentence, nothing between sentences. */
  pauseAfterMs: number;
}

/**
 * Utterances for a list of units: one per sentence, with `joinNext` units joined to the next one's first
 * sentence. Long units are split only at sentence boundaries, and the joins add no silence (AUD-8).
 */
export function utterances(units: readonly SpeechUnit[]): Utterance[] {
  const out: Utterance[] = [];
  let carry: Utterance | null = null;
  units.forEach((u, unit) => {
    const ranges = u.sentences.length ? u.sentences : [{ start: 0, end: u.text.length }];
    ranges.forEach((r, k) => {
      const lastOfUnit = k === ranges.length - 1;
      const piece = u.text.slice(r.start, r.end);
      const utt: Utterance = carry ?? { text: "", parts: [], pauseAfterMs: 0 };
      if (utt.text) utt.text += " ";
      utt.parts.push({ unit, from: r.start, to: r.end, at: utt.text.length });
      utt.text += piece;
      carry = null;
      if (lastOfUnit && u.joinNext && unit < units.length - 1) {
        carry = utt;
        return;
      }
      utt.pauseAfterMs = lastOfUnit ? u.pauseAfterMs : 0;
      out.push(utt);
    });
  });
  if (carry) out.push(carry);
  return out;
}

/** Where an utterance character index falls: the unit and its spoken offset. */
export function utterancePoint(u: Utterance, charIndex: number): { unit: number; offset: number } | null {
  let hit: Utterance["parts"][number] | undefined;
  for (const p of u.parts) if (p.at <= charIndex) hit = p;
  if (!hit) return null;
  return { unit: hit.unit, offset: hit.from + Math.min(charIndex - hit.at, hit.to - hit.from) };
}

/** The first unit at or after a locator, by block order (`seqOf` gives each block's seq). */
export function unitAt(
  units: readonly SpeechUnit[],
  at: Locator,
  seqOf: (blockId: string) => number | undefined,
): number {
  const seq = seqOf(at.blockId);
  if (seq === undefined) return 0;
  const i = units.findIndex((u) => u.seq >= seq);
  return i < 0 ? units.length : i;
}
