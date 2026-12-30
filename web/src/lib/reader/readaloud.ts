// SPDX-License-Identifier: AGPL-3.0-only
// Device read-aloud on the web (audio §4.0, AUD-40 to AUD-44, WEB-39): the browser's own speech voices read
// the book from speech units (AUD-41), one sentence at a time, so pauses come from the units (AUD-8) and
// skipping works by sentence and paragraph. Word callbacks are mapped through each unit's offset map to
// canonical ranges and painted by the engine's read-along decoration (AUD-42); without them the sentence
// being spoken is highlighted. No book text leaves the device (AUD-40). Listening counts as reading: a span
// for every sentence spoken with word callbacks, or every block without them; skips and new starting points
// are jumps (AUD-44, SYNC-27). Kept free of the page so it is tested with a fake speech engine.
import {
  type Block,
  type Locator,
  narrated,
  type SectionRole,
  type SpeechUnit,
  speechUnits,
  spokenRange,
  spokenWord,
  type TextRange,
  type Utterance,
  utterancePoint,
  utterances,
} from "@lore/api";
import type { ListeningPoint } from "./listening.ts";

/** The parts of `speechSynthesis` read-aloud uses. */
export interface SpeechSynthLike {
  speak(u: SpeechSynthesisUtterance): void;
  cancel(): void;
  /** Chromium can be left paused after a cancel; resuming before speaking clears that. */
  resume?(): void;
  getVoices(): SpeechSynthesisVoice[];
}

export interface ReadAloudDeps {
  synth: SpeechSynthLike;
  utter(text: string): SpeechSynthesisUtterance;
  /** The book's sections in reading order. */
  sections: { id: string; role: SectionRole }[];
  blocks(sectionId: string): Promise<Block[]>;
  /** The book's language (BCP 47); picks voices and normalisation rules. */
  language: string | null;
  /** What is said for a table, which is skipped (AUD-9). */
  tableNote: string;
  /** Paint the word and sentence being spoken (the engine's `readAlongSpeak`). */
  speak(spoken: { word: TextRange | null; sentence: TextRange | null }): void;
  /** Clear the highlight (the engine's `readAlongStop`). */
  stopHighlight(): void;
  /** Listening reports (AUD-44): spans of what was spoken, jumps for skips and new starting points. */
  report(kind: "span" | "jump", from: Locator, to: Locator): void;
  /** Where listening is now (AUD-29). */
  save(p: ListeningPoint): void;
  /** Something the player shows changed. */
  onChange(): void;
  /** A clock for pauses and the sleep timer (tests use fake timers). */
  now?: () => number;
}

export type ReadAloudStatus = "stopped" | "loading" | "playing" | "paused";
export type SleepTimer = { kind: "minutes"; minutes: number; until: number } | { kind: "section" } | null;

interface LoadedSection {
  id: string;
  units: SpeechUnit[];
  utts: Utterance[];
  seq: Map<string, number>;
}

/**
 * Voices for a language: those whose tag shares its primary subtag. Only voices installed on the device:
 * some browsers also list online ones, which send the text they read to the browser's maker (AUD-40).
 */
export function voicesFor(all: SpeechSynthesisVoice[], language: string | null): SpeechSynthesisVoice[] {
  const primary = (language || "en").toLowerCase().split("-")[0];
  return all.filter((v) => v.localService && v.lang.toLowerCase().replace("_", "-").split("-")[0] === primary);
}

export class ReadAloud {
  status: ReadAloudStatus = "stopped";
  /** Whether the voice gives word callbacks; null until an utterance has shown it (AUD-42). */
  words: boolean | null = null;
  rate = 1;
  voiceURI: string | null = null;
  sleep: SleepTimer = null;
  /** The last speech error the platform gave, other than the ones read-aloud caused itself. */
  error: string | null = null;
  private readonly d: ReadAloudDeps;
  private section: LoadedSection | null = null;
  private readonly cache = new Map<string, LoadedSection>();
  private index = 0;
  /** Where in the current utterance speech starts again: the last word boundary, or 0. */
  private char = 0;
  /** Bumped whenever speech is cancelled, so late events from the old utterance are ignored. */
  private token = 0;
  private spanFrom: Locator | null = null;
  private here: Locator | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private sleepTimer: ReturnType<typeof setTimeout> | null = null;
  private stopAtSentenceEnd = false;

  constructor(deps: ReadAloudDeps) {
    this.d = deps;
  }

  /** Installed voices for the book's language (AUD-43, WEB-39). */
  voices(): SpeechSynthesisVoice[] {
    return voicesFor(this.d.synth.getVoices(), this.d.language);
  }

  /** The section being read, if any. */
  get sectionId(): string | null {
    return this.section?.id ?? null;
  }

  /** Where speech is now: the word last spoken, or where it will start. */
  get position(): Locator | null {
    return this.here;
  }

  private voice(): SpeechSynthesisVoice | null {
    const list = this.voices();
    return list.find((v) => v.voiceURI === this.voiceURI) ?? list.find((v) => v.default) ?? list[0] ?? null;
  }

  private async load(sectionId: string): Promise<LoadedSection> {
    const hit = this.cache.get(sectionId);
    if (hit) return hit;
    const blocks = await this.d.blocks(sectionId);
    const units = speechUnits(blocks, { language: this.d.language, tableNote: this.d.tableNote });
    const loaded = { id: sectionId, units, utts: utterances(units), seq: new Map(blocks.map((b) => [b.id, b.seq])) };
    this.cache.set(sectionId, loaded);
    return loaded;
  }

  /** The utterance and character to start from at a locator: the word there, else the next one spoken. */
  private locate(s: LoadedSection, at: Locator): { index: number; char: number } {
    const seqAt = s.seq.get(at.blockId) ?? -1;
    for (let i = 0; i < s.utts.length; i++) {
      for (const p of s.utts[i]!.parts) {
        const unit = s.units[p.unit]!;
        if (unit.seq > seqAt) return { index: i, char: p.at };
        if (unit.blockId !== at.blockId) continue;
        const e = unit.map.find(
          (m) => m.spokenStart >= p.from && m.spokenStart < p.to && m.offset + m.length > at.offset,
        );
        if (e) return { index: i, char: p.at + e.spokenStart - p.from };
      }
    }
    return { index: s.utts.length, char: 0 };
  }

  /** The canonical range an utterance speaks from a character on. */
  private uttRange(s: LoadedSection, u: Utterance, from = 0): TextRange | null {
    let start: Locator | null = null;
    let end: Locator | null = null;
    for (const p of u.parts) {
      if (p.at + (p.to - p.from) <= from) continue;
      const r = spokenRange(s.units[p.unit]!, Math.max(p.from, p.from + from - p.at), p.to);
      if (!r) continue;
      start ??= r.start;
      end = r.end;
    }
    return start && end ? { start, end } : null;
  }

  /**
   * Play from a locator in a section (AUD-31 "play from here"). `jumpFrom` is where the reader was, when the
   * starting point is a new one they chose (a tapped word): that is a jump (AUD-44).
   */
  async play(at: Locator, sectionId: string, jumpFrom?: Locator): Promise<void> {
    this.halt();
    this.error = null;
    this.status = "loading";
    this.d.onChange();
    const token = this.token;
    const s = await this.load(sectionId);
    if (token !== this.token) return;
    this.section = s;
    const { index, char } = this.locate(s, at);
    this.index = index;
    this.char = char;
    const u = s.utts[index];
    const start = (u && this.uttRange(s, u, char)?.start) ?? at;
    if (jumpFrom && (jumpFrom.blockId !== start.blockId || jumpFrom.offset !== start.offset)) {
      this.d.report("jump", jumpFrom, start);
    }
    this.spanFrom = start;
    this.here = start;
    this.status = "playing";
    this.d.onChange();
    if (index >= s.utts.length) await this.nextSection();
    else this.speakSoon();
  }

  pause(): void {
    if (this.status !== "playing" && this.status !== "loading") return;
    this.halt();
    this.status = "paused";
    this.saveHere();
    this.d.onChange();
  }

  resume(): void {
    if (this.status !== "paused" || !this.section) return;
    this.status = "playing";
    this.d.onChange();
    this.speakSoon();
  }

  stop(): void {
    this.halt();
    if (this.sleepTimer) clearTimeout(this.sleepTimer);
    this.sleepTimer = null;
    this.sleep = null;
    this.stopAtSentenceEnd = false;
    const was = this.status;
    this.status = "stopped";
    this.d.stopHighlight();
    if (was !== "stopped") this.saveHere();
    this.d.onChange();
  }

  /** Speed and voice apply at once: the sentence starts again from the last word spoken. */
  configure(o: { rate?: number; voiceURI?: string | null }): void {
    if (o.rate !== undefined) this.rate = Math.min(3, Math.max(0.5, o.rate));
    if (o.voiceURI !== undefined) this.voiceURI = o.voiceURI;
    if (this.status === "playing" && this.section) {
      this.halt();
      this.speakSoon();
    }
  }

  /** Sleep after some minutes (at the end of the sentence then), at the end of the section, or never (AUD-43). */
  setSleep(t: number | "section" | null): void {
    if (this.sleepTimer) clearTimeout(this.sleepTimer);
    this.sleepTimer = null;
    this.stopAtSentenceEnd = false;
    const now = this.d.now?.() ?? Date.now();
    if (typeof t === "number") {
      this.sleep = { kind: "minutes", minutes: t, until: now + t * 60_000 };
      this.sleepTimer = setTimeout(() => {
        this.sleepTimer = null;
        if (this.status === "playing") this.stopAtSentenceEnd = true;
        else this.stop();
      }, t * 60_000);
    } else this.sleep = t === "section" ? { kind: "section" } : null;
    this.d.onChange();
  }

  /** Previous or next sentence or paragraph (AUD-43): a jump. */
  async skip(by: "sentence" | "paragraph", dir: 1 | -1): Promise<void> {
    const s = this.section;
    if (!s || this.status === "stopped") return;
    const from = this.here;
    let to = this.index + dir;
    if (by === "paragraph") {
      const units = s.utts[this.index]?.parts.map((p) => p.unit) ?? [0];
      const startOf = (unit: number): number => s.utts.findIndex((u) => u.parts.some((p) => p.unit === unit));
      if (dir > 0) {
        const last = Math.max(...units);
        to = s.utts.findIndex((u, i) => i > this.index && u.parts[0]!.unit > last);
        if (to < 0) to = s.utts.length;
      } else {
        const first = Math.min(...units);
        const own = startOf(first);
        to = this.index > own || this.char > 0 ? own : startOf(Math.max(0, first - 1));
      }
    } else if (dir < 0 && this.char > 0) {
      // Back from inside a sentence goes to its start first.
      to = this.index;
    }
    if (to >= s.utts.length) {
      // Past the last sentence of the book: nothing to skip to, so reading aloud ends.
      const next = this.followingSection(s.id);
      if (!next) {
        this.stop();
        return;
      }
      this.halt();
      const token = this.token;
      const loaded = await this.load(next);
      if (token !== this.token) return;
      this.section = loaded;
      to = 0;
    } else this.halt();
    this.index = Math.max(0, to);
    this.char = 0;
    const u = this.section!.utts[this.index];
    const start = u ? this.uttRange(this.section!, u)?.start : undefined;
    if (start) {
      if (from) this.d.report("jump", from, start);
      this.spanFrom = start;
      this.here = start;
    }
    this.saveHere();
    if (this.status === "playing") this.speakSoon();
    else if (u) this.d.speak({ word: null, sentence: this.uttRange(this.section!, u) });
    this.d.onChange();
  }

  /** Cancels speech and any pause between sentences; events from what was cancelled are ignored. */
  private halt(): void {
    this.token++;
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    this.pauseTimer = null;
    this.d.synth.cancel();
  }

  /**
   * Speak the current utterance on the next turn: browsers can drop an utterance queued in the same turn as
   * the cancel before it.
   */
  private speakSoon(): void {
    const token = this.token;
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null;
      if (token === this.token && this.status === "playing") this.speakCurrent();
    }, 0);
  }

  private saveHere(): void {
    if (this.section && this.here) this.d.save({ sectionId: this.section.id, locator: this.here });
  }

  private speakCurrent(): void {
    const s = this.section;
    if (!s) return;
    const utt = s.utts[this.index];
    if (!utt) {
      void this.nextSection();
      return;
    }
    const voice = this.voice();
    if (!voice) {
      // Without one the browser would choose, and it may choose an online voice (AUD-40).
      this.error = "voice-unavailable";
      this.stop();
      return;
    }
    const token = this.token;
    const base = this.char;
    const text = utt.text.slice(base);
    const sentence = this.uttRange(s, utt, base);
    let heard = false;
    const u = this.d.utter(text);
    u.lang = this.d.language ?? "";
    u.rate = this.rate;
    u.voice = voice;
    this.d.synth.resume?.();
    u.onstart = () => {
      if (token === this.token) this.d.speak({ word: null, sentence });
    };
    u.onboundary = (e) => {
      if (token !== this.token || (e.name && e.name !== "word")) return;
      const at = base + e.charIndex;
      const pt = utterancePoint(utt, at);
      if (!pt) return;
      const word = spokenWord(s.units[pt.unit]!, pt.offset);
      if (!word) return;
      heard = true;
      if (this.words !== true) {
        this.words = true;
        this.d.onChange();
      }
      this.char = at;
      this.here = word.start;
      this.d.speak({ word, sentence });
    };
    u.onend = () => {
      if (token === this.token) this.finished(utt, heard);
    };
    u.onerror = (e) => {
      if (token !== this.token || e.error === "interrupted" || e.error === "canceled") return;
      this.error = e.error;
      this.stop();
    };
    this.d.synth.speak(u);
  }

  /** An utterance ended: report what was heard, then wait its pause and go on (AUD-8, AUD-44). */
  private finished(utt: Utterance, heard: boolean): void {
    const s = this.section!;
    const range = this.uttRange(s, utt);
    if (range && !heard && this.words === null) {
      this.words = false;
      this.d.onChange();
    }
    const last = utt.parts.at(-1)!;
    const unit = s.units[last.unit]!;
    const endsBlock = last.to >= (unit.sentences.at(-1)?.end ?? unit.text.length);
    if (range && this.spanFrom && (heard || endsBlock)) {
      this.d.report("span", this.spanFrom, range.end);
      this.spanFrom = range.end;
    }
    if (range) this.here = range.end;
    if (endsBlock) this.saveHere();
    if (this.stopAtSentenceEnd) {
      this.stop();
      return;
    }
    this.index += 1;
    this.char = 0;
    const token = this.token;
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null;
      if (token !== this.token) return;
      if (this.index < s.utts.length) this.speakCurrent();
      else void this.nextSection();
    }, utt.pauseAfterMs);
  }

  private followingSection(id: string): string | null {
    const i = this.d.sections.findIndex((x) => x.id === id);
    const next = this.d.sections.slice(i + 1).find((x) => narrated(x.role, true));
    return next?.id ?? null;
  }

  /** The end of a section: on to the next narrated one (notes are never read, AUD-9), or stop. */
  private async nextSection(): Promise<void> {
    const s = this.section;
    const next = s && this.sleep?.kind !== "section" ? this.followingSection(s.id) : null;
    if (!next) {
      this.stop();
      return;
    }
    const token = this.token;
    const loaded = await this.load(next);
    if (token !== this.token || this.status !== "playing") return;
    this.section = loaded;
    this.index = 0;
    this.char = 0;
    // Spans start again in the new section, so none covers the sections skipped on the way (SYNC-27).
    const first = loaded.utts[0];
    const start = first ? this.uttRange(loaded, first)?.start : undefined;
    if (start) {
      this.spanFrom = start;
      this.here = start;
    }
    this.d.onChange();
    this.speakCurrent();
  }
}
