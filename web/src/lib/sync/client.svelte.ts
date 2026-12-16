// SPDX-License-Identifier: AGPL-3.0-only
// The web app's side of the sync protocol (SYNC-41, WEB-3): the same pull and push with client ids and
// base revisions as every client, online only. Unsent changes are held in memory, never in durable
// browser storage (WEB-I4); while any are waiting the status says so and closing the tab warns.
import type { Envelope, MutationResult } from "@lore/api";

export type SyncStatus = "saved" | "pending" | "attention";

/** Something that holds writes before sending them: a debounce, or a batch kept after a failure. */
export interface Writer {
  /** True while it holds writes it has not sent. */
  unsent(): boolean;
  /** Send them now, with keepalive, because the page is closing. */
  flush(keepalive: true): unknown;
}

/** Retries are bounded (SYNC-16): network and server errors back off with jitter, up to a cap. */
const backoffMs = [500, 2000, 8000];

export class SyncClient {
  readonly ownerId: string;
  /** In-flight or queued writes. */
  pending = $state(0);
  /** A write that failed for good, or the owner changed: shown, never retried silently. */
  failed = $state(false);
  private ownerChanged = false;
  readonly status: SyncStatus = $derived(this.failed ? "attention" : this.pending > 0 ? "pending" : "saved");
  private hints: EventSource | null = null;
  private readonly writers = new Set<Writer>();
  /** Writes in flight without keepalive: closing the page would cut them off. */
  private exposed = 0;
  /**
   * Closing sends what is only waiting for its debounce, with keepalive, and warns when that may not be
   * enough: writes that would be cut off, or writes held after a failure (SYNC-41).
   */
  private readonly onUnload = (e: BeforeUnloadEvent): void => {
    const held = [...this.writers].some((w) => w.unsent());
    const exposed = this.exposed;
    for (const w of this.writers) void w.flush(true);
    if (exposed > 0 || (held && this.failed)) e.preventDefault();
  };

  constructor(ownerId: string) {
    this.ownerId = ownerId;
    if (typeof window !== "undefined") window.addEventListener("beforeunload", this.onUnload);
  }

  /** Count `w`'s writes as unsent until the returned function is called. */
  track(w: Writer): () => void {
    this.writers.add(w);
    return () => this.writers.delete(w);
  }

  close(): void {
    this.hints?.close();
    this.hints = null;
    if (typeof window !== "undefined") window.removeEventListener("beforeunload", this.onUnload);
  }

  /**
   * Send a JSON request, retrying network and server errors a bounded number of times. Resolves with the
   * response (any status) or rejects after the last retry.
   */
  async send(method: string, path: string, body?: unknown, opts: { keepalive?: boolean } = {}): Promise<Response> {
    this.pending++;
    const exposed = method !== "GET" && !opts.keepalive;
    if (exposed) this.exposed++;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const res = await fetch(path, {
            method,
            credentials: "same-origin",
            headers: {
              accept: "application/json",
              ...(body !== undefined ? { "content-type": "application/json" } : {}),
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            ...(opts.keepalive ? { keepalive: true } : {}),
          });
          if (res.status < 500 || attempt >= backoffMs.length) {
            // A later success clears a passing failure; a change of owner stays until the page reloads.
            if (res.ok && !this.ownerChanged) this.failed = false;
            if (res.status === 409) {
              const problem = (await res.clone().json()) as { code?: string };
              // Signed in as someone else in another tab: stop and write nothing (SYNC-17).
              if (problem.code === "sync.owner-mismatch") this.failed = this.ownerChanged = true;
            }
            if (res.status === 401 || res.status >= 500) this.failed = true;
            return res;
          }
        } catch (e) {
          // The page is going away: nothing to retry, and no failure to show.
          if ((e as Error).name === "AbortError") throw e;
          if (attempt >= backoffMs.length) {
            this.failed = true;
            throw e;
          }
        }
        await new Promise((r) => setTimeout(r, backoffMs[attempt]! * (0.75 + Math.random() / 2)));
      }
    } finally {
      this.pending--;
      if (exposed) this.exposed--;
    }
  }

  async push(mutations: unknown[], opts: { keepalive?: boolean } = {}): Promise<MutationResult[]> {
    const res = await this.send("POST", "/api/v1/sync/push", { expectedOwner: this.ownerId, mutations }, opts);
    if (!res.ok) throw new Error(`${res.status}`);
    return ((await res.json()) as { results: MutationResult[] }).results;
  }

  async pull(q: { types?: string[]; bookId?: string } = {}): Promise<Envelope[]> {
    const out: Envelope[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const qs = new URLSearchParams({ expectedOwner: this.ownerId });
      if (q.types) qs.set("types", q.types.join(","));
      if (q.bookId) qs.set("bookId", q.bookId);
      if (cursor) qs.set("cursor", cursor);
      const res = await fetch(`/api/v1/sync/changes?${qs}`, { credentials: "same-origin" });
      if (!res.ok) throw new Error(`${res.status}`);
      const j = (await res.json()) as { changes: Envelope[]; nextCursor: string; hasMore: boolean };
      out.push(...j.changes);
      cursor = j.nextCursor;
      if (!j.hasMore) break;
    }
    return out;
  }

  /** Call `fn` when the server says this user's records changed (SYNC-42). */
  watch(fn: () => void): void {
    if (typeof EventSource === "undefined" || this.hints) return;
    let first = true;
    this.hints = new EventSource(`/api/v1/sync/hints?expectedOwner=${encodeURIComponent(this.ownerId)}`);
    this.hints.addEventListener("changes", () => {
      // The first event is the current number on connect; only later ones are news.
      if (first) first = false;
      else fn();
    });
  }

  /** A fresh client id for a new record or mutation (SYNC-3, SYNC-5). */
  static id(prefix = ""): string {
    return (prefix + crypto.randomUUID().replace(/-/g, "")).slice(0, 64);
  }
}
