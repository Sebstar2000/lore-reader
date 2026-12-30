// SPDX-License-Identifier: AGPL-3.0-only
// Author answers rest on the book (PHIL-7, G1, G5): a paragraph in the author's voice that states something
// is shown only once one of its citations has survived the release checks. What needs none is a question to
// the reader, saying that the texts are silent, a greeting, or saying that this is a simulation.
//
// This stands after `Release` and holds text back; it never looks at whether a citation supports the
// sentence beside it, which is a matter for the judged evals. The words it knows for silence are English:
// in another language an answer that is only silence is asked for again and then withheld with a message
// that says no passage could be found for it, which is still true.
import type { ReleaseEvent, ReleaseHit, ReleaseStep } from "./release.ts";
import type { TurnCitation, TurnLabel } from "./store.ts";

/** Asks for the answer again when its first paragraph rested on no passage. It must not invite silence. */
export const groundingInstruction =
  "Your last answer stated something without the number of a passage that says it. Answer again from the numbered passages: after each thing you say as the author, put the number of the passage that gives it, like [2]. If any passage bears on the question, answer from it, in whatever words it uses. Only if none does, say so plainly and add nothing of your own.";

/** Shown when no attempt could be tied to the book. */
export const ungroundedMessage =
  "This answer couldn't be tied to a passage in the book, so it isn't shown. Try asking about something the book says.";

const marker = /\[(\d{1,4})\]/g;
const cut =
  /(?<=[.!?…]["”'’)*_]*)\s+|\s*[;—–]\s*|\n+|,\s+(?=(?:but|yet|though|although|so|still)\b)|,?\s+and\s+(?=(?:I|we|it|they|you)\b)/u;
const question = /\?["”'’)*_\s]*$/;
/** What an author calls the book: the subject of a sentence about its silence. */
const texts = String.raw`^(?:(?:but|and|here|sadly|no|yet|so),?\s+)*(?:(?:the|this|these|those|my|our)\s+(?:\w+\s+){0,2}?(?:texts?|passages?|book|pages?|works?|writings?|words|chapters?|letters?)(?:\s+(?:of mine|here|before me|given|themselves|itself|I have))*|it|they)`;
const no = String.raw`(?:do(?:es)?n['’]t|do(?:es)? not|did(?:n['’]t| not)|ha(?:s|ve)(?:n['’]t| not)|never|nowhere)`;
/** Each pattern takes the clause from its start, so words of silence inside a claim do not excuse it. */
const silence = [
  new RegExp(
    String.raw`${texts}\s+${no}\s+(?:\w+ly\s+)?(?:address|mention|discuss|cover|treat of|speak (?:of|about|to|on)|say|touch (?:on|upon)|take up|answer|consider|contain)`,
    "iu",
  ),
  new RegExp(
    String.raw`${texts}\s+(?:says?|said|contains?|offers?|gives?) nothing(?=$|[,.!]|\s+(?:about|of|on|to|that|here|at all|more|further|direct)\b)`,
    "iu",
  ),
  new RegExp(String.raw`(?:${texts}\s+(?:is|are|was|were)|^I(?: am|['’]m)) silent\b`, "iu"),
  // Whatever the author calls their own pieces.
  /^my \w+ (?:(?:don['’]t|do not|did(?:n['’]t| not)|never) (?:address|mention|discuss)\b|(?:say nothing|are silent) (?:about|of|on)\b)/i,
  /^I (?:(?:did(?:n['’]t| not)|have(?:n['’]t| not)|never|nowhere) (?:\w+ly )?(?:address|mention|discuss|write|wrote|written|speak of|spoke|spoken|say|said)|(?:wrote|said|say|left|have written|have said) nothing(?=$|[,.!]| (?:about|of|on|to|that|here|at all|more)\b))/i,
  /^(?:there is )?nothing (?:here\b|in (?:the|this|these|my) (?:texts?|book|passages?|pages?|writings?)\b)/i,
  /\b(?:is|are|was|were) not (?:addressed|mentioned|discussed|covered)\b/i,
  /^I (?:(?:cannot|can['’]t|can not|won['’]t|will not) (?:say|guess|tell|answer|know|speak)|(?:don['’]t|do not) know)\b(?! (?:\w+ ){0,3}?(?:that|enough)\b)(?! \w+ly\b)/i,
];
const other = [
  /^I(?: am|['’]m) (?:only |just )?(?:an? )?(?:AI|artificial|simulat\w+)\b/i,
  /^(?:an? |the )?(?:AI )?simulation (?:built|made|of|from)\b/i,
  /^(?:I|this (?:is|voice|answer))\b.*\bsimulat(?:ion|ed)\b/i,
  /^(?:hello|hi|greetings|welcome|good (?:morning|day|evening)|thank you|thanks)(?=$|[,.!—]| (?:to you|friend|reader|there|for)\b)/i,
  /^(?:ask|tell) me\b/i,
  // Every word needs a space or stop before it: without that a run of capitals takes exponential time.
  /^I(?: am|['’]m)(?:[\s,.!]+(?:\p{Lu}[\p{L}'’-]*|of|the|de|van|von))+[\s,.!]*$/u,
];

/** Whether a stretch of an answer states nothing that would need a passage behind it. */
export function needsNoPassage(paragraph: string): boolean {
  return paragraph
    .replace(/[*_#>]/g, "")
    .split(cut)
    .map((s) => s?.trim() ?? "")
    .filter((s) => /[\p{L}\p{N}]/u.test(s))
    .every(
      (s) =>
        question.test(s) ||
        silence.some((r) => r.test(s)) ||
        (s.split(/\s+/).length <= 12 && other.some((r) => r.test(s))),
    );
}

/** A paragraph that only introduces the next: "Three things:", or a heading, which is short and no sentence. */
const heading = /^\s*(?:#{1,6}\s+([^\n]*)|\*\*([^*\n]+)\*\*)\s*$/;
const leadIn = (p: string): boolean => {
  if (/:["”'’)*_\s]*$/.test(p)) return true;
  const h = heading.exec(p);
  const words = (h?.[1] ?? h?.[2] ?? "").trim();
  return words !== "" && !/[.!…]["”'’)*_]*$/.test(words) && words.split(/\s+/).length <= 10;
};

interface Source {
  push(chunk: string): ReleaseStep;
  end(): ReleaseStep;
}

/**
 * A release whose text passes paragraph by paragraph, each once it is known to rest on the book. A paragraph
 * that does not is left out when others are already shown; when it would open the answer it is a hit, so the
 * pipeline asks again (`last` false), or it is left out too (`last` true). An answer left with nothing is a hit.
 */
export class GroundedRelease {
  private readonly inner: Source;
  private readonly last: boolean;
  private readonly supports: (c: TurnCitation) => boolean;
  /** Citation numbers released so far that name the author's own text. */
  private readonly good = new Set<number>();
  private held: ReleaseEvent[] = [];
  /** The paragraph so far, and whether it may pass. */
  private para = "";
  private open: boolean;
  private breaks = 0;
  /** Where the source is, what was left out before here, and where the last left-out text ended. */
  private at: number;
  private removed = 0;
  private removedTo = -1;
  private shown = false;

  constructor(
    inner: Source,
    o: {
      last: boolean;
      /** Whether a citation is to text the author wrote (not a translator's note). */
      supports: (c: TurnCitation) => boolean;
      /** A continuation (CONV-46): what was already shown, whose last paragraph goes on. */
      prior?: string;
    },
  ) {
    this.inner = inner;
    this.last = o.last;
    this.supports = o.supports;
    this.at = o.prior?.length ?? 0;
    this.open = /\[\d{1,4}\][^\n]*$/.test(o.prior ?? "");
  }

  push(chunk: string): ReleaseStep {
    return this.step(this.inner.push(chunk), false);
  }

  end(): ReleaseStep {
    return this.step(this.inner.end(), true);
  }

  private step(s: ReleaseStep, final: boolean): ReleaseStep {
    const out: ReleaseEvent[] = [];
    if (s.hit) return { events: s.events, hit: s.hit };
    let hit: ReleaseHit | undefined;
    for (const e of s.events) {
      if (e.type === "check") out.push(e);
      else if (e.type === "citation") {
        if (this.supports(e.citation)) this.good.add(e.citation.handle);
        this.put(out, e);
      } else if (e.type === "label") {
        // A label for text that was left out goes with it.
        if (e.label.from < this.removedTo) continue;
        this.put(out, {
          type: "label",
          label: { ...e.label, from: e.label.from - this.removed, to: e.label.to - this.removed },
        });
      } else hit ??= this.text(out, e.text);
      if (hit) return { events: out.filter((x) => x.type === "check"), hit };
    }
    if (final) {
      hit = this.close(out, true);
      if (!hit && !this.shown) hit = { kind: "ungrounded" };
      if (hit) return { events: out.filter((x) => x.type === "check"), hit };
    }
    return { events: out };
  }

  private text(out: ReleaseEvent[], text: string): ReleaseHit | undefined {
    let from = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (c === "\n") this.breaks++;
      else if (!/\s/.test(c)) {
        const para = this.breaks > 1 ? this.para + text.slice(from, i) : "";
        if (para.trim() && !leadIn(para)) {
          this.add(out, text.slice(from, i));
          from = i;
          const hit = this.close(out, false);
          if (hit) return hit;
        }
        this.breaks = 0;
      }
    }
    this.add(out, text.slice(from));
    return undefined;
  }

  private add(out: ReleaseEvent[], text: string): void {
    if (!text) return;
    this.para += text;
    this.at += text.length;
    this.put(out, { type: "text", text });
    if (!this.open && [...this.para.matchAll(marker)].some((m) => this.good.has(Number(m[1])))) this.flush(out);
  }

  private put(out: ReleaseEvent[], e: ReleaseEvent): void {
    if (this.open) this.pass(out, e);
    else this.held.push(e);
  }

  private pass(out: ReleaseEvent[], e: ReleaseEvent): void {
    if (e.type === "text" && e.text.trim()) this.shown = true;
    const before = out.at(-1);
    if (e.type === "text" && before?.type === "text") before.text += e.text;
    else out.push(e.type === "text" ? { ...e } : e);
  }

  private flush(out: ReleaseEvent[]): void {
    this.open = true;
    for (const e of this.held) this.pass(out, e);
    this.held = [];
  }

  /** The paragraph is over: it passes, is left out, or ends the attempt. */
  private close(out: ReleaseEvent[], final: boolean): ReleaseHit | undefined {
    if (!this.open && this.para.trim()) {
      if (needsNoPassage(this.para)) this.flush(out);
      else if (!this.shown && !this.last) return { kind: "ungrounded" };
      else {
        this.removed += this.para.length;
        this.removedTo = this.at;
        // A citation is announced once: a later paragraph may use the same number.
        this.held = this.held.filter((e) => e.type === "citation");
        out.push({ type: "check", check: { kind: "ungrounded-removed" } });
      }
    } else if (final) this.flush(out);
    this.para = "";
    this.open = false;
    return undefined;
  }
}

/** Asks for an explanation again when nothing in it could be shown. */
export const explainGroundingInstruction =
  "Your last answer could not be tied to the passages. Answer again: say what the selected words come to in this place, and put the number of the passage that shows it after each sentence, like [2]. If the passages do not show what they mean, say so plainly and add nothing of your own.";

/** Quotation marks opened and not closed: a sentence inside a quotation does not end the one it stands in. */
const inQuote = (t: string): boolean =>
  (t.match(/“/g)?.length ?? 0) > (t.match(/”/g)?.length ?? 0) || (t.match(/"/g)?.length ?? 0) % 2 === 1;

/** The sentences of a text, end to end; the numbers after a sentence belong to it. */
function sentences(text: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  const end = /[.!?…]["”'’)*_]*(?:\s*\[\d{1,4}\])*(?:\s+(?=["“'‘(*_]*[\p{Lu}\p{N}])|\s*$)|\n+/gu;
  let from = 0;
  for (const m of text.matchAll(end)) {
    const so = text.slice(from, m.index);
    const line = m[0].startsWith("\n");
    if (!line && /(?:^|[\s("“'‘])(?:Mr|Mrs|Ms|Dr|St|Prof|Rev|Capt|Col|Gen|Sr|Jr|vs|cf|No|\p{Lu})$/u.test(so)) continue;
    if (!line && inQuote(so + m[0])) continue;
    out.push({ from, to: m.index + m[0].length });
    from = m.index + m[0].length;
  }
  if (from < text.length) out.push({ from, to: text.length });
  return out;
}

/** Text that stops at the end of a sentence. */
const ended = /[.!?…]["”'’)*_]*(?:\s*\[\d{1,4}\])*\s*$/;

const title =
  "(?:Mr|Mrs|Miss|Ms|Dr|Sir|Lady|Lord|Madame|Monsieur|Captain|Colonel|General|Major|Father|Mother|Uncle|Aunt|Professor|Doctor|Saint|St|King|Queen|Prince|Princess)";
/** A name inside a sentence, where nothing but a name asks for a capital, with the word before it. */
const naming = new RegExp(String.raw`(\p{Ll}+)[,;]?\s+(${title}\.?\s+)?(\p{Lu}[\p{Ll}\p{Lu}'’-]+)`, "gu");
/** Capitals that are no one's name, and what comes before a place. */
const general = new RegExp(
  `^(?:${title}|God|Bible|Christ|Christian|English|French|Latin|Greek|German|Italian|Spanish|Hebrew|Roman|Scottish|Irish|Welsh|British|European|American|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|January|February|March|April|May|June|July|August|September|October|November|December|Christmas|Easter)$`,
  "u",
);
const placeWords = new Set(["in", "at", "of", "from", "near", "into", "through", "towards", "toward"]);
const bare = (w: string): string => w.replace(/['’]s?$/, "");
const wordsOf = (t: string): string[] => (t.match(/[\p{L}'’-]+/gu) ?? []).map(bare);

/**
 * How often a text names each of its people and things. A word is a name where it has a capital inside a
 * sentence, and not mostly without one; places and general words are left out.
 */
export function namesUsed(texts: readonly string[]): Map<string, number> {
  const inside = new Map<string, { all: number; place: number }>();
  const written = new Map<string, number>();
  for (const t of texts) {
    for (const w of wordsOf(t)) written.set(w, (written.get(w) ?? 0) + 1);
    for (const m of t.matchAll(naming)) {
      const name = bare(m[3]!);
      if (general.test(name) || /^I['’]/.test(name)) continue;
      const u = inside.get(name) ?? { all: 0, place: 0 };
      u.all++;
      if (!m[2] && placeWords.has(m[1]!)) u.place++;
      inside.set(name, u);
    }
  }
  const out = new Map<string, number>();
  for (const [name, u] of inside)
    if (u.place * 2 < u.all && (written.get(name.toLowerCase()) ?? 0) < u.all)
      out.set(name, written.get(name) ?? u.all);
  return out;
}
/** Named this often in the text read, a name is someone or something of this book, not an allusion in it. */
const often = 3;

/**
 * An explanation told apart into what the book shows and what is general knowledge (CONV-47, G3), whatever the
 * model marked. It is short, so it is held until it is whole. A sentence with the number of a passage passes. One
 * without is general knowledge: labelled as such where that is allowed, and left out where it is not. While part
 * of the book is still ahead, one that names someone of the book is about the book, so it needs a passage and is
 * never outside knowledge, marked as such or not (B11): that is how a model that remembers the story would tell
 * it. A claim about the story that names nobody cannot be told from general knowledge here; the label is then
 * what the reader has to go by.
 */
export class ExplainRelease {
  private readonly inner: Source;
  private readonly o: {
    /** The year general knowledge is dated to where the model gave none, or null when none is allowed. */
    outsideDate: string | null;
    /** The names in the text read (`namesUsed`), or null when nothing is ahead to be given away. */
    names: ReadonlyMap<string, number> | null;
    /** The selected words. */
    words: string;
    supports: (c: TurnCitation) => boolean;
    /** The text a continuation goes on from (CONV-46), or nothing. */
    prior: string;
  };
  private readonly events: ReleaseEvent[] = [];

  constructor(inner: Source, o: ExplainRelease["o"]) {
    this.inner = inner;
    this.o = o;
  }

  push(chunk: string): ReleaseStep {
    const s = this.inner.push(chunk);
    if (s.hit) return s;
    this.events.push(...s.events);
    return { events: [] };
  }

  end(): ReleaseStep {
    const s = this.inner.end();
    if (s.hit) return s;
    this.events.push(...s.events);
    const checks = this.events.filter((e) => e.type === "check");
    const text = this.events.map((e) => (e.type === "text" ? e.text : "")).join("");
    if (!text.trim()) return { events: checks, hit: { kind: "ungrounded" } };
    const at = this.o.prior.length;
    const citations = new Map<number, ReleaseEvent>();
    const good = new Set<number>();
    const labels: TurnLabel[] = [];
    for (const e of this.events) {
      if (e.type === "label") labels.push({ ...e.label, from: e.label.from - at, to: e.label.to - at });
      if (e.type !== "citation") continue;
      citations.set(e.citation.handle, e);
      if (this.o.supports(e.citation)) good.add(e.citation.handle);
    }
    const blocks = labels.filter((l) => l.kind === "outside-knowledge").sort((x, y) => x.from - y.from);

    // The sentences; those that a marked block or a quotation runs through are judged together.
    const units: { from: number; to: number }[] = [];
    for (const u of sentences(text)) {
      const last = units.at(-1);
      if (last && labels.some((l) => l.from < last.to && l.to > u.from)) last.to = u.to;
      else units.push({ ...u });
    }

    const out: ReleaseEvent[] = [];
    const outside: { from: number; to: number; date: string }[] = [];
    const cited = new Set<number>();
    let shown = "";
    let removed = false;
    /** A sentence about the story was left out: what follows may go on with it ("She then..."). */
    let telling = false;
    for (const u of units) {
      const whole = text.slice(u.from, u.to);
      const marked = blocks.filter((l) => l.from < u.to && l.to > u.from);
      let own = "";
      let p = u.from;
      for (const l of marked) {
        own += `${text.slice(p, l.from)} `;
        p = l.to;
      }
      own += text.slice(p, u.to);
      const bare = !/[\p{L}\p{N}]/u.test(own.replace(marker, ""));
      const based = [...own.matchAll(marker)].some((m) => good.has(Number(m[1])));
      // What a cut-off sentence goes on with was already begun before the reader (CONV-46).
      const goesOn = u.from === 0 && at > 0 && !ended.test(this.o.prior);
      const free = bare || based || goesOn || needsNoPassage(own);
      const story =
        marked.some((l) => this.story(text.slice(l.from, l.to), true)) ||
        ((!free || (goesOn && !based)) && this.story(own, false));
      if (!whole.trim()) {
        if (shown) out.push({ type: "text", text: whole });
        if (shown) shown += whole;
        continue;
      }
      if (based && !story) telling = false;
      const outsideHere = marked.length > 0 || !free;
      if (story || (outsideHere && (telling || this.o.outsideDate === null))) {
        telling ||= story;
        removed = true;
        continue;
      }
      const lead = shown ? whole : whole.trimStart();
      const start = u.to - lead.length;
      const to = shown.length;
      for (const m of lead.matchAll(marker)) {
        const h = Number(m[1]);
        if (citations.has(h) && !cited.has(h)) out.push(citations.get(h)!);
        cited.add(h);
      }
      out.push({ type: "text", text: lead });
      shown += lead;
      for (const l of labels)
        if (l.kind !== "outside-knowledge" && l.from >= start && l.to <= u.to)
          out.push({ type: "label", label: { ...l, from: at + to + l.from - start, to: at + to + l.to - start } });
      const year = this.o.outsideDate ?? "";
      if (!free) outside.push({ from: to, to: to + lead.trimEnd().length, date: marked[0]?.date ?? year });
      else
        for (const l of marked)
          outside.push({ from: to + l.from - start, to: to + l.to - start, date: l.date ?? year });
    }
    if (removed) checks.push({ type: "check", check: { kind: "ungrounded-removed" } });
    if (!shown.trim()) return { events: checks, hit: { kind: "ungrounded" } };
    // Neighbouring stretches are one stretch to the reader.
    const joined: typeof outside = [];
    for (const l of outside) {
      const last = joined.at(-1);
      if (last && last.date === l.date && !shown.slice(last.to, l.from).trim()) last.to = l.to;
      else joined.push({ ...l });
    }
    for (const l of joined)
      out.push({
        type: "label",
        label: { kind: "outside-knowledge", from: at + l.from, to: at + l.to, date: l.date },
      });
    return { events: [...checks, ...out] };
  }

  /**
   * Whether a stretch names someone of this book. One use in the text is enough, but for a selected word: one that
   * the text hardly uses may be an allusion, and is what was asked about.
   */
  private story(text: string, marked: boolean): boolean {
    const names = this.o.names;
    if (!names) return false;
    const selected = new Set(wordsOf(this.o.words));
    if (!marked && /^\s*["“(*_]*(?:He|She|His|Her)\b/.test(text)) return true;
    return wordsOf(text).some((w) => (names.get(w) ?? 0) >= (selected.has(w) ? often : 1));
  }
}
