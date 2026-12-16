// SPDX-License-Identifier: AGPL-3.0-only
// Reading progress on the server (WEB-24, SYNC-19, SYNC-21 to SYNC-29). The reader reports movement, not
// only position: a page turned forward in order is a reading span, contents, search, links and the
// scrubber are jumps; opening, restoring, reflowing and popovers send nothing (B6, SYNC-22). Reports are
// batched and flushed every few seconds and when the page is hidden. The server computes the frontier;
// the reader only shows what the server returns.
import type { Envelope, Locator, ReadingReport, ReadingStateBody, TextRange } from "@lore/api";
import type { PositionReport } from "@lore/engine";
import { SyncClient } from "../sync/client.svelte.ts";

export type ReadingState = Envelope & { body: ReadingStateBody };

export interface ReportResponse {
  state: ReadingState;
  results: { reportId: string; status: string; advanced?: boolean }[];
  position: "applied" | "conflict" | "none" | "kept";
}

/**
 * Turns position reports into reading reports; pure, so it is tested without a server. Pages turned to follow
 * read-aloud send nothing themselves: the player reports what it spoke, block by block (AUD-44), so listening
 * is counted once and only for words actually spoken.
 */
export function toReport(r: PositionReport, previous: Locator | null, id: () => string): ReadingReport | null {
  if (r.movement === "read") {
    if (!r.readingSpan) return null;
    return { reportId: id(), kind: "span", from: r.readingSpan.start, to: r.readingSpan.end, via: "reading" };
  }
  if (r.movement === "jump" || r.movement === "assistive") {
    return { reportId: id(), kind: "jump", from: previous ?? r.locator, to: r.locator, via: "reading" };
  }
  // open, restore, reflow: not reading (B6).
  return null;
}

export class ReadingProgress {
  state: ReadingState;
  private readonly client: SyncClient;
  private readonly bookId: string;
  private readonly contentVersion: string;
  private queue: ReadingReport[] = [];
  private position: { locator: Locator; visibleRange: TextRange } | null = null;
  private last: Locator | null = null;
  private readonly untrack: () => void;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> | null = null;
  private rerun = false;
  private rerunKeepalive = false;
  private readonly onState: (s: ReadingState, advancedNone: boolean) => void;
  private readonly onHide = (): void => {
    if (document.visibilityState === "hidden") void this.flush(true);
  };
  /** Flush this long after the first movement not yet sent (SYNC-19). */
  static readonly delayMs = 3000;
  /** Retry a failed flush after this long, while the reader is still open. */
  static readonly retryMs = 30_000;
  static readonly maxBatch = 200;

  constructor(d: {
    client: SyncClient;
    bookId: string;
    contentVersion: string;
    state: ReadingState;
    /** Called with every state the server returns; `stalled` when spans were sent and none advanced. */
    onState: (s: ReadingState, stalled: boolean) => void;
  }) {
    this.client = d.client;
    this.bookId = d.bookId;
    this.contentVersion = d.contentVersion;
    this.state = d.state;
    this.onState = d.onState;
    this.last = d.state.body.position;
    this.untrack = d.client.track(this);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.onHide);
  }

  close(): void {
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.onHide);
    this.untrack();
    void this.flush(true);
  }

  /** Reports or a position not yet sent: waiting for the delay, or kept after a failed flush. */
  unsent(): boolean {
    return this.queue.length > 0 || this.position !== null;
  }

  /** Record one engine position report. */
  record(r: PositionReport): void {
    const rep = toReport(r, this.last, () => SyncClient.id("r"));
    // Following the audio moves the position (the page the reader sees) without a report of its own.
    if (!rep && r.movement !== "follow-audio") return;
    if (rep) this.queue.push(rep);
    this.position = { locator: r.locator, visibleRange: r.visibleRange };
    this.last = r.locator;
    this.schedule();
  }

  /**
   * Record what read-aloud spoke (AUD-44, SYNC-27): a span for each block or sentence spoken in order, a jump
   * for a skip or a new starting point.
   */
  recordListening(kind: "span" | "jump", from: Locator, to: Locator): void {
    this.queue.push({ reportId: SyncClient.id("r"), kind, from, to, via: "listening" });
    this.schedule();
  }

  /** Flush a few seconds after the first unsent report, so steady reading or listening still saves (SYNC-19). */
  private schedule(): void {
    this.timer ??= setTimeout(() => void this.flush(), ReadingProgress.delayMs);
  }

  /** Send what is queued. Single-flight: a call during a flush runs once more after it (SYNC-15). */
  flush(keepalive = false): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.flushing) {
      this.rerun = true;
      // A flush asked for while the page closes must go out with keepalive too.
      this.rerunKeepalive ||= keepalive;
      return this.flushing;
    }
    this.flushing = this.run(keepalive).finally(() => {
      this.flushing = null;
      if (this.rerun) {
        const k = this.rerunKeepalive;
        this.rerun = false;
        this.rerunKeepalive = false;
        void this.flush(k);
      }
    });
    return this.flushing;
  }

  private async run(keepalive: boolean): Promise<void> {
    if (!this.queue.length && !this.position) return;
    // At most the server's batch limit at a time; the rest follows in the rerun (SYNC-12).
    const reports = this.queue.splice(0, ReadingProgress.maxBatch);
    if (this.queue.length) {
      this.rerun = true;
      this.rerunKeepalive ||= keepalive;
    }
    const position = this.position;
    this.position = null;
    let attempt = 0;
    let base = this.state.revision;
    for (;;) {
      const res = await this.client
        .send(
          "POST",
          `/api/v1/books/${encodeURIComponent(this.bookId)}/reading/reports`,
          {
            expectedOwner: this.client.ownerId,
            contentVersion: this.contentVersion,
            reports,
            ...(position ? { position: { baseRevision: base, ...position } } : {}),
          },
          { keepalive },
        )
        .catch(() => null);
      if (!res || !res.ok) {
        // Keep the reports and the position for a later flush; ids make resending harmless. A refusal
        // (4xx) is permanent for this batch and the sync status already shows it.
        if (!res || res.status >= 500) {
          this.queue.unshift(...reports);
          this.position ??= position;
          this.timer ??= setTimeout(() => void this.flush(), ReadingProgress.retryMs);
        }
        return;
      }
      const out = await body<ReportResponse>(res);
      if (!out) {
        // The answer was cut off (the page is closing): resend later; ids make that harmless.
        this.queue.unshift(...reports);
        this.position ??= position;
        return;
      }
      this.state = out.state;
      const spans = out.results.filter((x, i) => reports[i]?.kind === "span" && x.status === "applied");
      this.onState(out.state, spans.length > 0 && spans.every((x) => !x.advanced));
      // The book is open here and the reader moved since that base: rebase the position once (SYNC-29).
      if (out.position === "conflict" && position && attempt++ < 1) {
        base = out.state.revision;
        reports.length = 0;
        continue;
      }
      return;
    }
  }

  /** "Mark as read up to here" (SYNC-24). */
  async markRead(locator: Locator): Promise<void> {
    await this.flush();
    // A failure shows in the sync status; the question is asked again on the next jump.
    const res = await this.client
      .send("POST", `/api/v1/books/${encodeURIComponent(this.bookId)}/reading/mark-read`, {
        expectedOwner: this.client.ownerId,
        contentVersion: this.contentVersion,
        locator,
      })
      .catch(() => null);
    const state = res?.ok ? await body<ReadingState>(res) : null;
    if (state) {
      this.state = state;
      this.onState(this.state, false);
    }
  }

  /** "Move my progress back to here" (SYNC-25), after the reader confirmed. */
  async moveBack(locator: Locator): Promise<boolean> {
    await this.flush();
    const res = await this.client
      .send("POST", `/api/v1/books/${encodeURIComponent(this.bookId)}/reading/move-back`, {
        expectedOwner: this.client.ownerId,
        contentVersion: this.contentVersion,
        locator,
        baseRevision: this.state.revision,
        confirmed: true,
      })
      .catch(() => null);
    const answer = res && (await body<ReadingState | { record?: ReadingState }>(res));
    if (!res || !answer) return false;
    if (res.ok) this.state = answer as ReadingState;
    else if ("record" in answer && answer.record) this.state = answer.record;
    this.onState(this.state, false);
    return res.ok;
  }

  /** Re-read the server's state (another device or tab moved it). */
  async refresh(): Promise<void> {
    // Aborted when the page goes away (Firefox reports that as an error): the next hint tries again.
    const res = await fetch(
      `/api/v1/books/${encodeURIComponent(this.bookId)}/reading?expectedOwner=${encodeURIComponent(this.client.ownerId)}`,
      { credentials: "same-origin" },
    ).catch(() => null);
    const s = res?.ok ? await body<ReadingState>(res) : null;
    if (!s) return;
    // Revisions only increase: an answer older than what a flush already returned is ignored.
    if (s.revision > this.state.revision) {
      this.state = s;
      this.onState(s, false);
    }
  }
}

/** A response body, or null when reading it failed (Firefox aborts it when the page goes away). */
async function body<T>(res: Response): Promise<T | null> {
  return (res.json() as Promise<T>).catch(() => null);
}
