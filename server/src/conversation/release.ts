// SPDX-License-Identifier: AGPL-3.0-only
// Screened release (conversation §6.4, CONV-26 step 11, CONV-27, CONV-I1). The model's text passes two
// stages before any of it reaches a reader or the database:
//
// 1. The markup reader turns the model's text into the text a reader sees. It holds back anything that
//    may still be markup: a citation handle `[n]`, a quotation until its closing mark and the handle
//    after it, and an outside-knowledge block until its end tag. Then it checks them: a handle must name
//    an item of the citation map and lie inside the boundary (G1); a quotation must match in-bounds
//    canonical text inside the passage it cites, through `screenQuote` (G2), or it is relabelled as
//    paraphrase or loses the wrong attribution; any quote-like span found only past the boundary is a
//    B11 hit, wherever it stands (an unclosed quotation, inside outside knowledge); outside knowledge is
//    kept, labelled and dated only where the voice and the reader allow it (G3). Whatever opens like an
//    outside tag is one, however it is spelled: its contents are shown only when the whole block is
//    well formed, dated and allowed, and are dropped through the end tag otherwise. A quotation that never
//    closes within its limit ends the attempt.
// 2. The boundary layer's stream screen (B11, BND-24 to BND-29b) then reads the visible text, as the
//    reader will see it: with citation markers and emphasis marks taken out, so removing markup can never
//    join two harmless pieces into a future term. It holds back unfinished words and stops on a future
//    term or an asserted reveal. Labels and citations are released with the text they follow.
//
// A hit ends the attempt; the turn pipeline retracts and regenerates once, then withholds (BND-27).
import { comparePoints } from "@lore/api";
import type { Boundary } from "../boundary/service.ts";
import type { BoundedData } from "../boundary/layer.ts";
import type { ScreenHit, StreamScreen } from "../boundary/screen.ts";
import type { CitationEntry } from "../context/assemble.ts";
import { type CheckEvent, clipText, type TurnCitation, type TurnLabel } from "./store.ts";

export type ReleaseHit =
  | ScreenHit
  | { kind: "quote-beyond" }
  | { kind: "quote-overflow" }
  /** Nothing in an author's answer rests on a passage (grounding.ts). */
  | { kind: "ungrounded" };

export type ReleaseEvent =
  | { type: "text"; text: string }
  | { type: "citation"; citation: TurnCitation }
  | { type: "label"; label: TurnLabel }
  | { type: "check"; check: CheckEvent };

export interface ReleaseStep {
  events: ReleaseEvent[];
  hit?: ReleaseHit;
}

export interface ReleaseDeps {
  bounded: BoundedData;
  boundary: Boundary;
  citationMap: readonly CitationEntry[];
  /** Outside knowledge is kept (labelled) only when the voice and the reader allow it (G3, CONV-41). */
  outsideAllowed: boolean;
  /** The boundary layer's screen for this answer, or null when the boundary is whole (BND-24). */
  screen: StreamScreen | null;
  /**
   * A continuation (CONV-46): the reply's text so far, already released. The screen reads it first, so a
   * term split across the join is still caught; offsets continue after it, and new citation numbers
   * follow its highest so they never name an earlier citation's passage.
   */
  prior?: { text: string; lastHandle: number };
}

const openQuotes = new Set(['"', "“"]);
const closeQuote: Record<string, string> = { '"': '"', "“": "”" };
/** A quotation still open after this many characters ends the attempt: it cannot be checked (CONV-46). */
const maxQuoteChars = 1200;
const maxOutsideChars = 2000;

/** Characters the reader never sees as letters: emphasis marks (WEB-6). Left out of what the screen reads. */
const invisible = /^[*_]$/;
/** A citation group: `[3]`, or several handles in one pair of brackets, `[3, 4]` or `[3; 4]`. */
const group = /^\[(\d{1,4}(?:\s*[,;]\s*\d{1,4}){0,7})\]/;
/** The start of a group that more text may complete. */
const groupStart = /^\[(?:\d{1,4}(?:\s*[,;]\s*\d{1,4}){0,7}\s*[,;]?\s*)?$/;
const handlesOf = (g: string): number[] => g.split(/[,;]/).map((x) => Number(x.trim()));
const groups = /\[\d{1,4}(?:\s*[,;]\s*\d{1,4}){0,7}\]/g;
/**
 * An outside tag as a model may write it: any case, spacing, quoting or suffix (`<OutsideKnowledge>`). The
 * attributes are read separately, so a tag that says its date in a way Lore does not know is still a tag.
 */
const tagName = String.raw`<\s{0,3}outside[\w-]*`;
const openTag = new RegExp(String.raw`^${tagName}([^<>]{0,200})>`, "i");
const openStart = new RegExp(String.raw`^${tagName}`, "i");
const anyOpen = new RegExp(tagName, "i");
/** The next opening or closing tag, for counting blocks inside blocks. */
const eitherTag = new RegExp(String.raw`(${tagName})|<\s{0,3}\/\s{0,3}outside[\w-]*\s{0,3}>`, "i");
const endTag = /<\s{0,3}\/\s{0,3}outside[\w-]*\s{0,3}>/i;
/** What may still become an outside tag, open or closing, once more text arrives. */
const tagStart = /^<\s{0,3}(?:\/\s{0,3})?(?:o(?:u(?:t(?:s(?:i(?:d(?:e[\w-]*\s{0,3})?)?)?)?)?)?)?$/i;
const dateOf = /(?:^|\s)date\s*=\s*(?:"([^"]*)"|'([^']*)'|“([^”]*)”|([^\s"'>]+))/i;
/** The year the knowledge comes from, or a day in it (G3). */
const dated = /^[12]\d{3}(?:-\d{2}(?:-\d{2})?)?$/;

type Pending = ReleaseEvent;

/** One answer attempt's release state. */
export class Release {
  private readonly d: ReleaseDeps;
  /** Model text not yet read by the markup reader. */
  private buf = "";
  /** UTF-16 length of the visible text produced so far (label offsets). */
  private shown = 0;
  /** Visible text and events from the markup reader that the screen has not passed yet. */
  private pending: Pending[] = [];
  /** Screen text fed so far, and how much of it the screen has passed. */
  private screenFed = 0;
  private screenPassed = 0;
  /** For each pending visible character, the screen text it needs passed before it is released. */
  private marks: number[] = [];
  /** Screen text for visible text not yet fed. */
  private unfed: string[] = [];
  /** How many outside blocks are open in text being dropped: everything through the last end tag goes. */
  private skipping = 0;
  private readonly cited = new Set<number>();
  private stopped: ReleaseHit | null = null;
  /** Screen text of the prior reply still held back by the screen: already shown, so not released again. */
  private skip = 0;
  /** Added to the model's citation handles in a continuation. */
  private readonly base: number;
  readonly text: string[] = [];

  constructor(d: ReleaseDeps) {
    this.d = d;
    this.base = d.prior?.lastHandle ?? 0;
    if (d.prior) {
      this.shown = d.prior.text.length;
      if (d.screen) {
        const fed = d.prior.text.replace(groups, "").replace(/[*_]/g, "");
        const s = d.screen.push(fed);
        if (s.hit) this.stopped = s.hit;
        else this.skip = fed.length - s.emit.length;
      }
    }
  }

  get released(): string {
    return this.text.join("");
  }

  push(chunk: string): ReleaseStep {
    return this.step(chunk, false);
  }

  end(): ReleaseStep {
    return this.step("", true);
  }

  private step(chunk: string, final: boolean): ReleaseStep {
    if (this.stopped) return { events: [], hit: this.stopped };
    this.read(chunk, final);
    if (this.stopped) return { events: this.checksOnly(), hit: this.stopped };
    const feed = this.takeFeed();
    if (!this.d.screen) {
      this.screenPassed = this.screenFed;
      return { events: this.drain(final) };
    }
    const pushed = this.d.screen.push(feed);
    const ended = final && !pushed.hit ? this.d.screen.end() : null;
    const s = {
      emit: pushed.emit + (ended?.emit ?? ""),
      hit: pushed.hit ?? ended?.hit,
      coMentions: [...(pushed.coMentions ?? []), ...(ended?.coMentions ?? [])],
    };
    const co = s.coMentions?.map(
      (p) => ({ type: "check", check: { kind: "reveal-pair-co-mention", pairId: p } }) as const,
    );
    if (s.hit) {
      this.stopped = s.hit;
      return { events: [...(co ?? []), ...this.checksOnly()], hit: s.hit };
    }
    const seen = Math.min(this.skip, s.emit.length);
    this.skip -= seen;
    this.screenPassed += s.emit.length - seen;
    return { events: [...(co ?? []), ...this.drain(final)] };
  }

  /** After a hit nothing more is released; the checks that explain it are kept. */
  private checksOnly(): ReleaseEvent[] {
    const out = this.pending.filter((e) => e.type === "check");
    this.pending = [];
    return out;
  }

  private takeFeed(): string {
    const f = this.unfed.join("");
    this.unfed = [];
    return f;
  }

  /** Releases pending visible text as far as the screen has passed it, with the events that follow it. */
  private drain(final: boolean): ReleaseEvent[] {
    const out: ReleaseEvent[] = [];
    while (this.pending.length) {
      const e = this.pending[0]!;
      if (e.type !== "text") {
        out.push(e);
        this.pending.shift();
        continue;
      }
      // How many of this piece's characters the screen has passed.
      let n = 0;
      while (n < e.text.length && this.marks[n]! <= this.screenPassed) n++;
      if (final) n = e.text.length;
      if (n === 0) break;
      this.out(out, e.text.slice(0, n));
      this.marks = this.marks.slice(n);
      if (n < e.text.length) {
        e.text = e.text.slice(n);
        break;
      }
      this.pending.shift();
    }
    return out;
  }

  private out(out: ReleaseEvent[], text: string): void {
    this.text.push(text);
    const last = out.at(-1);
    if (last?.type === "text") last.text += text;
    else out.push({ type: "text", text });
  }

  private event(e: ReleaseEvent): void {
    this.pending.push(e);
  }

  /**
   * Visible text from the markup reader. The screen reads it without emphasis marks, or reads nothing for
   * it when `transparent` (a citation marker, shown as a link). Each character is released once the
   * screen has passed every screen character up to it.
   */
  private emit(text: string, transparent = false): void {
    if (!text) return;
    this.shown += text.length;
    let fed = "";
    for (const ch of text) {
      // Surrogate pairs count two UTF-16 units, as offsets do.
      const units = ch.length;
      if (!transparent && !invisible.test(ch)) {
        fed += ch;
        this.screenFed += units;
      }
      for (let u = 0; u < units; u++) this.marks.push(this.screenFed);
    }
    this.unfed.push(fed);
    const last = this.pending.at(-1);
    if (last?.type === "text") last.text += text;
    else this.pending.push({ type: "text", text });
  }

  /** Reads markup from the model's text; holds back what may still be markup unless `final`. */
  private read(more: string, final: boolean): void {
    this.buf += more;
    for (;;) {
      while (this.skipping) {
        const at = eitherTag.exec(this.buf);
        if (!at) {
          // Keep only what could be the start of a tag.
          const lt = this.buf.lastIndexOf("<");
          this.buf = final || lt < 0 || this.buf.length - lt > 80 ? "" : this.buf.slice(lt);
          return;
        }
        this.buf = this.buf.slice(at.index + at[0].length);
        this.skipping += at[1] ? 1 : -1;
      }
      const i = this.nextSpecial(this.buf);
      if (i < 0) {
        this.emit(this.buf);
        this.buf = "";
        return;
      }
      this.emit(this.buf.slice(0, i));
      this.buf = this.buf.slice(i);
      const r = this.markupAt(final);
      if (r === "wait" || r === "hit") return;
    }
  }

  private nextSpecial(s: string): number {
    for (let i = 0; i < s.length; i++) {
      const c = s[i]!;
      if (c === "[" || c === "<" || openQuotes.has(c)) return i;
    }
    return -1;
  }

  /** A quote-like span: a hit when it is found only past the boundary (B11). */
  private beyond(inner: string, handle?: number): boolean {
    if (this.d.bounded.screenQuote(this.d.boundary, inner).status !== "beyond") return false;
    this.event({ type: "check", check: { kind: "quote-beyond", ...(handle !== undefined ? { handle } : {}) } });
    this.stopped = { kind: "quote-beyond" };
    return true;
  }

  /**
   * Handles the markup that starts the buffer: consumes it and returns "done", returns "wait" when more
   * text is needed to decide, or "hit" after a B11 hit.
   */
  private markupAt(final: boolean): "done" | "wait" | "hit" {
    const s = this.buf;
    const c = s[0]!;
    if (c === "[") {
      const m = group.exec(s);
      if (m) {
        for (const h of handlesOf(m[1]!)) this.cite(h);
        this.buf = s.slice(m[0].length);
        return "done";
      }
      if (!final && groupStart.test(s)) return "wait";
      this.emit("[");
      this.buf = s.slice(1);
      return "done";
    }
    if (c === "<") {
      if (openStart.test(s)) {
        const drop = (reason: string, rest?: string): "done" => {
          this.event({ type: "check", check: { kind: "outside-removed", reason } });
          // Without a known end, the reader drops text until every block opened from here is closed.
          this.buf = rest ?? s.slice(openStart.exec(s)![0].length);
          this.skipping = rest === undefined ? 1 : 0;
          return "done";
        };
        const open = openTag.exec(s);
        const close = endTag.exec(s);
        if (!open || !close || close.index < open[0].length) {
          if (!final && !close && s.length < maxOutsideChars) return "wait";
          // A tag that never ends, or a block that is unclosed or too long, was never labelled: all of it goes.
          if (!close) return drop("unclosed");
          return drop("malformed");
        }
        const rest = s.slice(close.index + close[0].length);
        const inside = s.slice(open[0].length, close.index);
        // One block inside another: what follows the first end tag still belongs to the outer one.
        if (anyOpen.test(inside)) return drop("nested");
        if (!this.d.outsideAllowed) return drop("not-allowed", rest);
        const d = dateOf.exec(open[1]!);
        const date = (d?.[1] ?? d?.[2] ?? d?.[3] ?? d?.[4] ?? "").trim();
        if (!dated.test(date)) return drop("undated", rest);
        const body = inside.replace(new RegExp(`\\s*${groups.source}`, "g"), "").trim();
        this.buf = rest;
        // Quotations inside outside knowledge are checked like any other (B11).
        for (const q of body.matchAll(/["“]([^"“”]+)["”]/g)) if (this.beyond(q[1]!)) return "hit";
        const from = this.shown;
        this.emit(body);
        this.event({ type: "label", label: { kind: "outside-knowledge", from, to: this.shown, date } });
        return "done";
      }
      // A stray closing tag is markup noise; anything else is text.
      const stray = endTag.exec(s);
      if (stray?.index === 0) {
        this.buf = s.slice(stray[0].length);
        return "done";
      }
      if (!final && tagStart.test(s)) return "wait";
      this.emit("<");
      this.buf = s.slice(1);
      return "done";
    }
    // A quotation: held until its closing mark and any handle right after it.
    const close = s.indexOf(closeQuote[c]!, 1);
    // An outside block inside a quotation can be neither checked nor labelled: the attempt ends.
    if (anyOpen.test(close < 0 ? s : s.slice(0, close))) {
      this.event({ type: "check", check: { kind: "outside-removed", reason: "in-quotation" } });
      this.stopped = { kind: "quote-overflow" };
      return "hit";
    }
    if (close < 0) {
      if (!final && s.length < maxQuoteChars) return "wait";
      if (this.beyond(s.slice(1))) return "hit";
      if (s.length >= maxQuoteChars) {
        // Too long to hold and check: the attempt ends, and the pipeline regenerates or withholds.
        this.event({ type: "check", check: { kind: "quote-relabelled", reason: "overflow" } });
        this.stopped = { kind: "quote-overflow" };
        return "hit";
      }
      // The stream ended inside a quotation: an unclosed quotation is paraphrase (CONV-46).
      this.paraphrase(s.slice(1), [], "unclosed");
      this.buf = "";
      return "done";
    }
    const after = s.slice(close + 1);
    const lead = /^\s?/.exec(after)![0];
    const rest = after.slice(lead.length);
    const h = rest.startsWith("[") ? group.exec(rest) : null;
    if (!h && !final && (rest === "" || (rest.startsWith("[") && groupStart.test(rest)))) return "wait";
    const inner = s.slice(1, close);
    const handles = h ? handlesOf(h[1]!) : [];
    this.buf = h ? rest.slice(h[0].length) : after;
    if (!inner.trim()) {
      this.emit(s.slice(0, close + 1));
      for (const x of handles) this.cite(x);
      return "done";
    }
    const q = this.d.bounded.screenQuote(this.d.boundary, inner);
    if (q.status === "beyond") {
      this.beyond(inner, handles[0]);
      return "hit";
    }
    if (q.status === "not-found") {
      this.paraphrase(inner, handles, "not-found");
      return "done";
    }
    // The handle must name the passage the quotation is from (G1, G2); a wrong one is dropped. With
    // several handles, the quotation is attributed to the first that holds it.
    const sources = handles.filter((x) => {
      const e = this.entry(x);
      return e !== null && quotedIn(e, q, inner);
    });
    const from = this.shown;
    this.emit(`${c}${inner}${closeQuote[c]}`);
    this.event({
      type: "label",
      label: {
        kind: "quotation-verified",
        from,
        to: this.shown,
        ...(sources[0] !== undefined ? { handle: sources[0] + this.base } : {}),
      },
    });
    if (sources.length) this.emit(" ");
    for (const x of handles) {
      if (sources.includes(x)) this.cite(x);
      else this.event({ type: "check", check: { kind: "citation-dropped", handle: x, reason: "not-the-source" } });
    }
    return "done";
  }

  private paraphrase(inner: string, handles: readonly number[], reason: string): void {
    this.event({
      type: "check",
      check: { kind: "quote-relabelled", reason, ...(handles[0] !== undefined ? { handle: handles[0] } : {}) },
    });
    const from = this.shown;
    this.emit(inner);
    this.event({ type: "label", label: { kind: "paraphrase", from, to: this.shown } });
    if (handles.length) this.emit(" ");
    for (const x of handles) this.cite(x);
  }

  private entry(handle: number): CitationEntry | null {
    const e = this.d.citationMap.find((x) => x.handle === handle);
    if (!e) return null;
    if (!this.d.bounded.containsRange(this.d.boundary, e.bookId, { start: e.start, end: e.end })) return null;
    return e;
  }

  /** A citation handle (G1): released as its marker with a citation event, or dropped and logged. */
  private cite(handle: number): void {
    const e = this.entry(handle);
    if (!e) {
      this.event({ type: "check", check: { kind: "citation-dropped", handle } });
      // The space before a dropped marker would be left dangling at a sentence end.
      return;
    }
    if (!this.cited.has(handle)) {
      this.cited.add(handle);
      this.event({ type: "citation", citation: { ...this.citationOf(e), handle: handle + this.base } });
    }
    // The marker is shown as a link, not as letters: the screen reads nothing for it.
    this.emit(`[${handle + this.base}]`, true);
  }

  private citationOf(e: CitationEntry): TurnCitation {
    const book = this.d.boundary.books.find((b) => b.bookId === e.bookId);
    const labels: TurnCitation["labels"] = [];
    // Past the reader point in an open book: signposted as ahead (D02, CONV-40).
    if (book?.signpostForward && comparePoints(e.end, book.readerPoint) > 0) labels.push("ahead");
    if (book?.unstarted) labels.push("not-started");
    return {
      handle: e.handle,
      bookId: e.bookId,
      contentVersion: e.contentVersion,
      start: e.start,
      end: e.end,
      labels,
      text: clipText(e.text, 600),
    };
  }
}

const norm = (s: string): string =>
  s.toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();

/** Whether a verified quotation lies in the cited passage: by the match's place, or in the passage's text. */
function quotedIn(
  e: CitationEntry,
  q: { bookId: string; start: { seq: number; offset: number }; end: { seq: number; offset: number } },
  inner: string,
): boolean {
  if (q.bookId === e.bookId && comparePoints(q.start, e.start) >= 0 && comparePoints(q.end, e.end) <= 0) return true;
  return e.text.length > 0 && norm(e.text).includes(norm(inner));
}
