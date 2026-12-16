// SPDX-License-Identifier: AGPL-3.0-only
// Screened release (conversation §6.4, CONV-26 step 11, CONV-27, CONV-I1). The model's text passes two
// stages before any of it reaches a reader or the database:
//
// 1. The boundary layer's stream screen (B11, BND-24 to BND-29b) holds back unfinished words and stops on
//    a future term or an asserted reveal.
// 2. The markup reader holds back anything that may still be markup: a citation handle `[n]`, a
//    quotation until its closing mark and the handle after it, and an outside-knowledge block until its
//    end tag. Then it checks them: a handle must name an item of the citation map and lie inside the
//    boundary (G1); a quotation must match in-bounds canonical text through `screenQuote` (G2), or it is
//    relabelled as paraphrase, and a quotation found only past the boundary is a B11 hit; outside
//    knowledge is kept, labelled and dated only where the voice and the reader allow it (G3).
//
// A hit ends the attempt; the turn pipeline retracts and regenerates once, then withholds (BND-27).
import { comparePoints } from "@lore/api";
import type { Boundary } from "../boundary/service.ts";
import type { BoundedData } from "../boundary/layer.ts";
import type { ScreenHit, StreamScreen } from "../boundary/screen.ts";
import type { CitationEntry } from "../context/assemble.ts";
import type { CheckEvent, TurnCitation, TurnLabel } from "./store.ts";

export type ReleaseHit = ScreenHit | { kind: "quote-beyond" };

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
}

const openQuotes = new Set(['"', "“"]);
const closeQuote: Record<string, string> = { '"': '"', "“": "”" };
/** A quotation longer than this was not a quotation; it is released as plain text and checked no further. */
const maxQuoteChars = 1200;
const maxOutsideChars = 2000;

/** One answer attempt's release state. */
export class Release {
  private readonly d: ReleaseDeps;
  /** Term-safe text not yet released by the markup reader. */
  private buf = "";
  /** UTF-16 length of everything released so far (label offsets). */
  private shown = 0;
  private readonly cited = new Set<number>();
  private stopped: ReleaseHit | null = null;
  readonly text: string[] = [];

  constructor(d: ReleaseDeps) {
    this.d = d;
  }

  get released(): string {
    return this.text.join("");
  }

  push(chunk: string): ReleaseStep {
    if (this.stopped) return { events: [], hit: this.stopped };
    if (!this.d.screen) return this.read(chunk, false);
    const s = this.d.screen.push(chunk);
    if (s.hit) return this.stop([], s.hit, s.coMentions);
    return this.withCo(this.read(s.emit, false), s.coMentions);
  }

  end(): ReleaseStep {
    if (this.stopped) return { events: [], hit: this.stopped };
    if (!this.d.screen) return this.read("", true);
    const s = this.d.screen.end();
    if (s.hit) return this.stop([], s.hit, s.coMentions);
    return this.withCo(this.read(s.emit, true), s.coMentions);
  }

  private withCo(step: ReleaseStep, co: string[] | undefined): ReleaseStep {
    if (!co?.length) return step;
    return {
      ...step,
      events: [
        ...co.map((p) => ({ type: "check", check: { kind: "reveal-pair-co-mention", pairId: p } }) as const),
        ...step.events,
      ],
    };
  }

  private stop(events: ReleaseEvent[], hit: ReleaseHit, co?: string[]): ReleaseStep {
    this.stopped = hit;
    return this.withCo({ events, hit }, co);
  }

  private emit(out: ReleaseEvent[], text: string): void {
    if (!text) return;
    this.text.push(text);
    this.shown += text.length;
    const last = out.at(-1);
    if (last?.type === "text") last.text += text;
    else out.push({ type: "text", text });
  }

  /** Reads markup from the term-safe text; holds back what may still be markup unless `final`. */
  private read(more: string, final: boolean): ReleaseStep {
    this.buf += more;
    const out: ReleaseEvent[] = [];
    for (;;) {
      const i = this.nextSpecial(this.buf);
      if (i < 0) {
        this.emit(out, this.buf);
        this.buf = "";
        break;
      }
      this.emit(out, this.buf.slice(0, i));
      this.buf = this.buf.slice(i);
      const r = this.markupAt(final, out);
      if (r === "wait") break;
      if (r === "hit") return { events: out, hit: this.stopped! };
    }
    return { events: out };
  }

  private nextSpecial(s: string): number {
    for (let i = 0; i < s.length; i++) {
      const c = s[i]!;
      if (c === "[" || c === "<" || openQuotes.has(c)) return i;
    }
    return -1;
  }

  /**
   * Handles the markup that starts the buffer: consumes it and returns "done", returns "wait" when more
   * text is needed to decide, or "hit" after a B11 hit.
   */
  private markupAt(final: boolean, out: ReleaseEvent[]): "done" | "wait" | "hit" {
    const s = this.buf;
    const c = s[0]!;
    if (c === "[") {
      const m = /^\[(\d{1,4})\]/.exec(s);
      if (m) {
        this.cite(Number(m[1]), out);
        this.buf = s.slice(m[0].length);
        return "done";
      }
      if (!final && /^\[\d{0,4}$/.test(s)) return "wait";
      this.emit(out, "[");
      this.buf = s.slice(1);
      return "done";
    }
    if (c === "<") {
      const open = /^<outside(?:\s+date="([^"<>]{0,32})")?\s*>/.exec(s);
      if (open) {
        const close = s.indexOf("</outside>", open[0].length);
        if (close < 0) {
          if (!final && s.length < maxOutsideChars) return "wait";
          // An unclosed or overlong block is dropped whole: it was never labelled.
          out.push({ type: "check", check: { kind: "outside-removed", reason: "unclosed" } });
          this.buf = "";
          return "done";
        }
        const body = s
          .slice(open[0].length, close)
          .replace(/\s*\[\d{1,4}\]/g, "")
          .trim();
        this.buf = s.slice(close + "</outside>".length);
        if (!this.d.outsideAllowed) {
          out.push({ type: "check", check: { kind: "outside-removed", reason: "not-allowed" } });
          return "done";
        }
        const from = this.shown;
        this.emit(out, body);
        out.push({
          type: "label",
          label: { kind: "outside-knowledge", from, to: this.shown, ...(open[1] ? { date: open[1] } : {}) },
        });
        return "done";
      }
      const maybe = "<outside".startsWith(s) || /^<outside[\s>]/.test(s) || "</outside>".startsWith(s);
      if (!final && maybe && s.length < 60 && !s.includes(">")) return "wait";
      // A stray closing tag is markup noise; anything else is text.
      if (s.startsWith("</outside>")) {
        this.buf = s.slice("</outside>".length);
        return "done";
      }
      this.emit(out, "<");
      this.buf = s.slice(1);
      return "done";
    }
    // A quotation: held until its closing mark and any handle right after it.
    const close = s.indexOf(closeQuote[c]!, 1);
    if (close < 0) {
      if (!final && s.length < maxQuoteChars) return "wait";
      if (s.length >= maxQuoteChars) {
        this.emit(out, c);
        this.buf = s.slice(1);
        return "done";
      }
      // The stream ended inside a quotation: an unclosed quotation is paraphrase (CONV-46).
      this.paraphrase(s.slice(1), undefined, out, "unclosed");
      this.buf = "";
      return "done";
    }
    const after = s.slice(close + 1);
    const h = /^\s?\[(\d{1,4})\]/.exec(after);
    if (!h && !final && /^\s?(\[\d{0,4})?$/.test(after)) return "wait";
    const inner = s.slice(1, close);
    const handle = h ? Number(h[1]) : undefined;
    this.buf = after.slice(h ? h[0].length : 0);
    if (!inner.trim()) {
      this.emit(out, s.slice(0, close + 1));
      if (handle !== undefined) this.cite(handle, out);
      return "done";
    }
    const q = this.d.bounded.screenQuote(this.d.boundary, inner);
    if (q.status === "beyond") {
      out.push({ type: "check", check: { kind: "quote-beyond", ...(handle !== undefined ? { handle } : {}) } });
      this.stopped = { kind: "quote-beyond" };
      return "hit";
    }
    if (q.status === "not-found") {
      this.paraphrase(inner, handle, out, "not-found");
      return "done";
    }
    const from = this.shown;
    this.emit(out, `${c}${inner}${closeQuote[c]}`);
    const ok = handle !== undefined && this.entry(handle) !== null;
    out.push({ type: "label", label: { kind: "quotation-verified", from, to: this.shown, ...(ok ? { handle } : {}) } });
    if (handle !== undefined) {
      this.emit(out, " ");
      this.cite(handle, out);
    }
    return "done";
  }

  private paraphrase(inner: string, handle: number | undefined, out: ReleaseEvent[], reason: string): void {
    out.push({
      type: "check",
      check: { kind: "quote-relabelled", reason, ...(handle !== undefined ? { handle } : {}) },
    });
    const from = this.shown;
    this.emit(out, inner);
    out.push({ type: "label", label: { kind: "paraphrase", from, to: this.shown } });
    if (handle !== undefined) {
      this.emit(out, " ");
      this.cite(handle, out);
    }
  }

  private entry(handle: number): CitationEntry | null {
    const e = this.d.citationMap.find((x) => x.handle === handle);
    if (!e) return null;
    if (!this.d.bounded.containsRange(this.d.boundary, e.bookId, { start: e.start, end: e.end })) return null;
    return e;
  }

  /** A citation handle (G1): released as its marker with a citation event, or dropped and logged. */
  private cite(handle: number, out: ReleaseEvent[]): void {
    const e = this.entry(handle);
    if (!e) {
      out.push({ type: "check", check: { kind: "citation-dropped", handle } });
      // The space before a dropped marker would be left dangling at a sentence end.
      return;
    }
    if (!this.cited.has(handle)) {
      this.cited.add(handle);
      out.push({ type: "citation", citation: this.citationOf(e) });
    }
    this.emit(out, `[${handle}]`);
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
      text: e.text.slice(0, 600),
    };
  }
}
