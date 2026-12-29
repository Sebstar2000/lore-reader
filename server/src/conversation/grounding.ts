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
import type { TurnCitation } from "./store.ts";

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
