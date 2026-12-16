// SPDX-License-Identifier: AGPL-3.0-only
// A book's annotations in the web reader (NOTE-1 to NOTE-14, NOTE-46). Records are created and changed
// through the sync protocol, like every client (NOTE-42); the list with locations comes from the notebook
// route. Nothing is kept in durable browser storage (WEB-I4): unsent changes live in memory and the reader
// shows "Saving…" until they are sent.
import {
  type AnnotationAnchor,
  type AnnotationBody,
  type Body,
  type Envelope,
  type HistoryEntry,
  type MergeStrategy,
  type MutationResult,
  type Patch,
  rebase,
} from "@lore/api";
import { SyncClient } from "../sync/client.svelte.ts";

export interface NotebookItem {
  id: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  body: AnnotationBody;
  history?: HistoryEntry[];
  location: {
    sectionTitle: string | null;
    chapter: number | null;
    percentage: number;
    sourcePage: string | null;
  } | null;
  point: { seq: number; offset: number } | null;
  needsRepair: boolean;
}

export interface Tag {
  id: string;
  name: string;
  mergedInto?: string;
}

export interface BookNotebook {
  book: { id: string; title: string | null; available: boolean; contentVersion: string | null };
  items: NotebookItem[];
  counts: { total: number; needsRepair: number; status: Record<string, number> };
  tags: Tag[];
}

/** The annotation type's merge strategies (sync-and-offline §7.2), for rebasing after a conflict. */
export const STRATEGIES: Record<string, MergeStrategy> = {
  bookId: "rebase",
  kind: "rebase",
  audience: "rebase",
  anchor: "rebase",
  colour: "rebase",
  noteText: "keep-both",
  title: "keep-both",
  tagIds: "set-merge",
  detached: "rebase",
  restoredFrom: "rebase",
  status: "server-only",
  confidence: "server-only",
  original: "server-only",
  repaired: "server-only",
  checkedVersion: "server-only",
};

const SERVER_ONLY = Object.keys(STRATEGIES).filter((k) => STRATEGIES[k] === "server-only");

function clientFields(b: Body): Body {
  return Object.fromEntries(Object.entries(b).filter(([k]) => !SERVER_ONLY.includes(k)));
}

export type Outcome = "saved" | "restored" | "changed-elsewhere" | "failed";

export class AnnotationStore {
  readonly bookId: string;
  private readonly client: SyncClient;
  notebook = $state<BookNotebook | null>(null);
  /** Records as the sync feed last gave them, by id: the base for the next edit. */
  private readonly records = new Map<string, Envelope>();

  constructor(client: SyncClient, bookId: string) {
    this.client = client;
    this.bookId = bookId;
  }

  get items(): NotebookItem[] {
    return this.notebook?.items ?? [];
  }

  get tags(): Tag[] {
    return this.notebook?.tags ?? [];
  }

  /** Reload the list (after a change here or a hint from another device). */
  async refresh(query = ""): Promise<BookNotebook | null> {
    let nb: BookNotebook;
    try {
      const res = await fetch(`/api/v1/annotations?bookId=${encodeURIComponent(this.bookId)}${query}`, {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      });
      if (!res.ok) return null;
      nb = (await res.json()) as BookNotebook;
    } catch {
      // Offline, or the page is leaving: keep what is shown; the next change hint reloads it.
      return null;
    }
    if (!query) {
      this.notebook = nb;
      for (const i of nb.items) {
        this.records.set(i.id, {
          type: "annotation",
          id: i.id,
          ownerId: this.client.ownerId,
          revision: i.revision,
          deleted: false,
          updatedAt: i.updatedAt,
          body: i.body as unknown as Body,
        });
      }
    }
    return nb;
  }

  /** Create a highlight, note or bookmark (capture needs nothing else, NOTE-I5). */
  async create(set: {
    kind: AnnotationBody["kind"];
    anchor: AnnotationAnchor;
    colour?: string;
    noteText?: string;
    title?: string;
    tagIds?: string[];
    restoredFrom?: string;
  }): Promise<string | null> {
    const id = SyncClient.id("a");
    const body: Body = { bookId: this.bookId, ...(set as unknown as Body) };
    const [r] = await this.safePush([
      { mutationId: SyncClient.id("m"), type: "annotation", id, op: "create", set: body },
    ]);
    await this.refresh();
    return r?.status === "applied" ? id : null;
  }

  /**
   * Change fields of an annotation. On a conflict the edit is rebased onto the server's record and sent
   * again, so text another device wrote meanwhile goes to the record's history (NOTE-43). If another device
   * deleted the record, an edit with note text comes back as a new record marked restored (§7.2, NOTE-44);
   * any other edit lets the delete stand.
   */
  async update(id: string, patch: Patch): Promise<Outcome> {
    const start = this.records.get(id);
    if (!start?.body) return "failed";
    const base = start.body;
    const working = Object.fromEntries(
      Object.entries({ ...base, ...patch.set }).filter(([k]) => !patch.clear.includes(k)),
    ) as Body;
    let current: Envelope = start;
    let out: Outcome = "failed";
    for (let attempt = 0; attempt < 3; attempt++) {
      const p = attempt === 0 ? patch : rebase({ base, working }, current.body ?? {}, STRATEGIES);
      if (attempt > 0 && !Object.keys(p.set).length && !p.clear.length) {
        out = "saved";
        break;
      }
      const [r] = await this.safePush([
        {
          mutationId: SyncClient.id("m"),
          type: "annotation",
          id,
          op: "update",
          baseRevision: current.revision,
          ...(attempt > 0 ? { rebasedFrom: start.revision } : {}),
          ...p,
        },
      ]);
      if (!r) break;
      if (r.status === "applied") {
        out = "saved";
        break;
      }
      if (r.status !== "conflict" || !r.record) break;
      if (r.record.deleted) {
        if (typeof working["noteText"] === "string" && working["noteText"] !== base["noteText"]) {
          const w = clientFields(working);
          const restored = await this.create({
            ...(w as unknown as Parameters<AnnotationStore["create"]>[0]),
            restoredFrom: id,
          });
          out = restored ? "restored" : "failed";
        } else out = "changed-elsewhere";
        break;
      }
      current = r.record;
    }
    await this.refresh();
    return out;
  }

  /** Delete, unless another device changed the note text meanwhile (then nothing is lost: ask again). */
  async remove(id: string): Promise<Outcome> {
    const rec = this.records.get(id);
    if (!rec) return "failed";
    const [r] = await this.safePush([
      { mutationId: SyncClient.id("m"), type: "annotation", id, op: "delete", baseRevision: rec.revision },
    ]);
    let out: Outcome = r?.status === "applied" ? "saved" : "failed";
    if (r?.status === "conflict" && r.record && !r.record.deleted) {
      if (r.record.body?.["noteText"] === rec.body?.["noteText"]) {
        const [again] = await this.safePush([
          { mutationId: SyncClient.id("m"), type: "annotation", id, op: "delete", baseRevision: r.record.revision },
        ]);
        out = again?.status === "applied" ? "saved" : "failed";
      } else out = "changed-elsewhere";
    }
    if (out === "saved") this.records.delete(id);
    await this.refresh();
    return out;
  }

  /** The tag with this name (case-insensitive), created when there is none (NOTE-28). */
  async tag(name: string): Promise<string | null> {
    const want = name.trim().replace(/\s+/g, " ");
    if (!want) return null;
    const have = this.tags.find(
      (t) => !t.mergedInto && t.name.toLocaleLowerCase("en") === want.toLocaleLowerCase("en"),
    );
    if (have) return have.id;
    const id = SyncClient.id("t");
    const [r] = await this.safePush([
      { mutationId: SyncClient.id("m"), type: "tag", id, op: "create", set: { name: want } },
    ]);
    // Another device made the same tag: adopt it.
    if (r?.status === "conflict" && r.record) return r.record.id;
    return r?.status === "applied" ? id : null;
  }

  private async safePush(mutations: unknown[]): Promise<(MutationResult | undefined)[]> {
    try {
      return await this.client.push(mutations);
    } catch {
      return [];
    }
  }
}

/** A short label for where an item is (D06: display numbering only). */
export function whereLabel(
  i: NotebookItem,
  sectionLabel: (title: string | null, chapter: number | null) => string,
): string {
  if (!i.location) return "";
  return `${sectionLabel(i.location.sectionTitle, i.location.chapter)} · ${Math.round(i.location.percentage)}%`;
}
