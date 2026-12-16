// SPDX-License-Identifier: AGPL-3.0-only
// The reader's listening state for one book (audio AUD-29): where read-aloud stopped, synced through the
// protocol as a `listeningState` record, apart from the reading state. The device that listened last wins
// (sync-and-offline §7.2). Device read-aloud has no audio time, so the locator is the position (AUD-43).
import type { Body, Envelope, Locator } from "@lore/api";
import { SyncClient } from "../sync/client.svelte.ts";

export interface ListeningPoint {
  sectionId: string;
  locator: Locator;
}

export class ListeningSync {
  private readonly client: SyncClient;
  private readonly bookId: string;
  private readonly contentVersion: string;
  private doc: Envelope | null;
  private wanted: ListeningPoint | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private saving: Promise<void> | null = null;
  private readonly untrack: () => void;
  static readonly delayMs = 2000;

  constructor(client: SyncClient, bookId: string, contentVersion: string, docs: Envelope[]) {
    this.client = client;
    this.bookId = bookId;
    this.contentVersion = contentVersion;
    this.doc = docs.find((d) => d.type === "listeningState" && !d.deleted && d.body?.["bookId"] === bookId) ?? null;
    this.untrack = client.track(this);
  }

  /** Where listening stopped, when it was on this copy of the text. */
  point(): ListeningPoint | null {
    const b = this.doc?.body;
    if (!b || b["contentVersion"] !== this.contentVersion) return null;
    return { sectionId: String(b["sectionId"]), locator: b["locator"] as unknown as Locator };
  }

  unsent(): boolean {
    return this.wanted !== null;
  }

  close(): void {
    this.untrack();
    void this.flush(true);
  }

  save(p: ListeningPoint): void {
    this.wanted = p;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), ListeningSync.delayMs);
  }

  async flush(keepalive = false): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.saving;
    const p = this.wanted;
    if (!p) return;
    this.wanted = null;
    const saving = this.write(p, keepalive).catch(() => {
      this.wanted ??= p;
    });
    this.saving = saving;
    await saving;
    if (this.saving === saving) this.saving = null;
  }

  private async write(p: ListeningPoint, keepalive: boolean): Promise<void> {
    const set: Body = {
      contentVersion: this.contentVersion,
      sectionId: p.sectionId,
      locator: { blockId: p.locator.blockId, offset: p.locator.offset },
      narrationId: null,
      ms: null,
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      const m = this.doc
        ? {
            mutationId: SyncClient.id("m"),
            type: "listeningState",
            id: this.doc.id,
            op: "update",
            baseRevision: this.doc.revision,
            set,
          }
        : {
            mutationId: SyncClient.id("m"),
            type: "listeningState",
            id: SyncClient.id("l"),
            op: "create",
            set: { bookId: this.bookId, ...set },
          };
      const [r] = await this.client.push([m], { keepalive });
      if (!r) return;
      // A conflict (another device, or a record made elsewhere for this book) carries the server's copy: this
      // device is the one listening now, so its point is written over it (§7.2).
      if (r.record) this.doc = r.record;
      if (r.status !== "conflict") return;
    }
  }
}
