// SPDX-License-Identifier: AGPL-3.0-only
// Conversation storage (conversation §7, data model §8). Conversations and turns are rows of their own:
// turns are created only by the server (SYNC-10), have an in-progress state and variants, and history is
// read per turn. A turn's `boundaryAt` is the BoundaryStamp list of the Boundary it was made under
// (BND-33), stored verbatim. Only released (screened) text is ever written (CONV-I1).
import type { DatabaseSync } from "node:sqlite";
import type { Point } from "@lore/api";
import type { BoundaryStamp } from "../boundary/layer.ts";
import type { Evidence, HistoryTurn, UnitFocus } from "../context/assemble.ts";
import type { BoundaryMode } from "../boundary/service.ts";
import { transaction } from "../db/database.ts";
import { uuid7, type Clock, type Ids } from "../determinism.ts";

export type ConversationKind = "single" | "compare" | "ensemble";

/** `explain` is the reader's one conversation of explanations for a book (CONV-47); any other is `chat`. */
export type ConversationPurpose = "chat" | "explain";

export interface Participant {
  /** Stable within the conversation (`p1`, `p2`...). */
  id: string;
  /** The voice descriptor id (`book:<id>`, `entity:<book>:<entity>`). */
  voiceId: string;
  identity: { kind: string; ref: string };
  stance: string;
  /** An author's name when the conversation began, so its record keeps saying whose voice it was. */
  name?: string;
}

export interface Conversation {
  id: string;
  kind: ConversationKind;
  purpose: ConversationPurpose;
  participants: Participant[];
  scope: { bookIds: string[] };
  boundaryMode: BoundaryMode;
  unstartedMembers: "signpost" | "exclude";
  title: string;
  titleCustom: boolean;
  revision: number;
  createdAt: string;
  lastActivityAt: string;
}

export type TurnStatus =
  "streaming" | "complete" | "stopped" | "truncated" | "blocked" | "withheld" | "failed" | "crisis";

/** Turns whose text may enter history (a failed or withheld reply never does). */
export const historyStatuses: ReadonlySet<TurnStatus> = new Set(["complete", "stopped", "truncated"]);

export interface Selection {
  bookId: string;
  contentVersion: string;
  start: Point;
  end: Point;
  /** The quote selector, re-resolved from canonical text (never the client's text, CONV-I2). */
  exact: string;
  orphaned?: boolean;
}

export interface TurnCitation {
  handle: number;
  bookId: string;
  contentVersion: string;
  start: Point;
  end: Point;
  labels: ("ahead" | "not-started")[];
  /** The cited text as the model was shown it (in bounds when released), for the peek and export. */
  text: string;
  orphaned?: boolean;
}

/** A span of the released reply text, in UTF-16 offsets. */
export interface TurnLabel {
  kind: "quotation-verified" | "paraphrase" | "outside-knowledge" | "signpost" | "simulation";
  from: number;
  to: number;
  handle?: number;
  date?: string;
}

export interface CheckEvent {
  kind:
    | "citation-dropped"
    | "quote-relabelled"
    | "quote-beyond"
    | "outside-removed"
    | "ungrounded-removed"
    | "ungrounded-regenerated"
    | "ungrounded-withheld"
    | "future-term-regenerated"
    | "future-term-withheld"
    | "reveal-pair-regenerated"
    | "reveal-pair-withheld"
    | "reveal-pair-co-mention"
    | "access-lost"
    | "boundary-changed";
  handle?: number;
  termId?: string;
  pairId?: string;
  reason?: string;
}

export interface Turn {
  id: string;
  conversationId: string;
  seq: number;
  clientTurnId: string | null;
  author: "reader" | "voice" | "lore";
  participantId: string | null;
  replyTo: string | null;
  variantIndex: number;
  selected: boolean;
  text: string;
  selection: Selection | null;
  boundaryAt: BoundaryStamp[];
  boundaryMode: BoundaryMode;
  /** The boundary label per book when the turn was made (for the "read on" divider). */
  boundaryLabels: Record<string, string>;
  status: TurnStatus;
  citations: TurnCitation[];
  /** What a reply by a voice with a horizon rested on (B10); null for any other. */
  evidence: Evidence | null;
  labels: TurnLabel[];
  checkEvents: CheckEvent[];
  safetyEvents: { kind: string }[];
  /**
   * The stance the reply was made in, and on a reader turn the one it asked for (PHIL-8): kept per turn, so
   * an answer stays labelled when a later one takes another stance. Null on turns made before M22.
   */
  stance: string | null;
  /** The unit the reader asked about, on the reader turn (§4.1). */
  unitFocus: UnitFocus | null;
  /** The reader asked for the text alone, on the reader turn: nothing from outside the book (G3). */
  textOnly: boolean;
  /** On the reader turn: it asked what its selection means (CONV-47), in words the server wrote. */
  explain: boolean;
  templateVersion: string | null;
  contextTraceId: string | null;
  usage: { inputTokens: number; outputTokens: number; cost: number | null; finishReason: string | null } | null;
  model: string | null;
  createdAt: string;
  completedAt: string | null;
}

interface ConversationRow {
  id: string;
  kind: string;
  purpose: string;
  participants: string;
  scope: string;
  boundary_mode: string;
  unstarted_members: string;
  title: string;
  title_custom: number;
  revision: number;
  created_at: string;
  last_activity_at: string;
}

interface TurnRow {
  id: string;
  conversation_id: string;
  seq: number;
  client_turn_id: string | null;
  author: string;
  participant_id: string | null;
  reply_to: string | null;
  variant_index: number;
  selected: number;
  text: string;
  selection: string | null;
  boundary_at: string;
  boundary_mode: string;
  boundary_labels: string;
  status: string;
  citations: string;
  evidence: string | null;
  labels: string;
  check_events: string;
  safety_events: string;
  stance: string | null;
  unit_focus: string | null;
  text_only: number;
  explain: number;
  template_version: string | null;
  context_trace_id: string | null;
  usage: string | null;
  model: string | null;
  created_at: string;
  completed_at: string | null;
}

function conversationOf(r: ConversationRow): Conversation {
  return {
    id: r.id,
    kind: r.kind as ConversationKind,
    purpose: r.purpose === "explain" ? "explain" : "chat",
    participants: JSON.parse(r.participants) as Participant[],
    scope: JSON.parse(r.scope) as Conversation["scope"],
    boundaryMode: r.boundary_mode as BoundaryMode,
    unstartedMembers: r.unstarted_members === "exclude" ? "exclude" : "signpost",
    title: r.title,
    titleCustom: r.title_custom === 1,
    revision: r.revision,
    createdAt: r.created_at,
    lastActivityAt: r.last_activity_at,
  };
}

function turnOf(r: TurnRow): Turn {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    seq: r.seq,
    clientTurnId: r.client_turn_id,
    author: r.author as Turn["author"],
    participantId: r.participant_id,
    replyTo: r.reply_to,
    variantIndex: r.variant_index,
    selected: r.selected === 1,
    text: r.text,
    selection: r.selection ? (JSON.parse(r.selection) as Selection) : null,
    boundaryAt: JSON.parse(r.boundary_at) as BoundaryStamp[],
    boundaryMode: r.boundary_mode as BoundaryMode,
    boundaryLabels: JSON.parse(r.boundary_labels) as Record<string, string>,
    status: r.status as TurnStatus,
    citations: JSON.parse(r.citations) as TurnCitation[],
    evidence: r.evidence ? (JSON.parse(r.evidence) as Evidence) : null,
    labels: JSON.parse(r.labels) as TurnLabel[],
    checkEvents: JSON.parse(r.check_events) as CheckEvent[],
    safetyEvents: JSON.parse(r.safety_events) as { kind: string }[],
    stance: r.stance,
    unitFocus: r.unit_focus ? (JSON.parse(r.unit_focus) as UnitFocus) : null,
    textOnly: r.text_only === 1,
    explain: r.explain === 1,
    templateVersion: r.template_version,
    contextTraceId: r.context_trace_id,
    usage: r.usage ? (JSON.parse(r.usage) as Turn["usage"]) : null,
    model: r.model,
    createdAt: r.created_at,
    completedAt: r.completed_at,
  };
}

/** Text cut to about `max` characters at a word boundary, with an ellipsis when something was left out. */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  // Never half a surrogate pair, for text with no space to cut at.
  const cut = text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
  const space = cut.search(/\s\S*$/);
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

/**
 * A title from the reader's first message, with no model call (CONV-15): the first line, whitespace
 * collapsed, cut at a word boundary near 60 characters.
 */
export function titleFrom(text: string): string {
  const line = (text.split(/\r?\n/).find((l) => l.trim()) ?? "").replace(/\s+/g, " ").trim();
  return clipText(line, 60);
}

export interface NewTurn {
  /** A turn id allocated earlier (the reply's, so the turn's provider calls can carry it). */
  id?: string;
  author: Turn["author"];
  clientTurnId?: string | null;
  participantId?: string | null;
  replyTo?: string | null;
  variantIndex?: number;
  text?: string;
  selection?: Selection | null;
  boundaryAt: BoundaryStamp[];
  boundaryMode: BoundaryMode;
  boundaryLabels?: Record<string, string>;
  status: TurnStatus;
  stance?: string | null;
  unitFocus?: UnitFocus | null;
  textOnly?: boolean;
  explain?: boolean;
  templateVersion?: string | null;
}

export type TurnPatch = Partial<
  Pick<
    Turn,
    | "text"
    | "status"
    | "citations"
    | "evidence"
    | "labels"
    | "checkEvents"
    | "safetyEvents"
    | "templateVersion"
    | "contextTraceId"
    | "usage"
    | "model"
    | "completedAt"
    // Only a continuation moves a stamp, and only to a wider one or back to the one it had (CONV-46, D19).
    | "boundaryAt"
    | "boundaryMode"
    | "boundaryLabels"
  >
>;

export class ConversationStore {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;
  private readonly ids: Ids;

  constructor(d: { db: DatabaseSync; clock: Clock; ids: Ids }) {
    this.db = d.db;
    this.clock = d.clock;
    this.ids = d.ids;
  }

  newId(): string {
    return uuid7(this.ids, this.clock.now());
  }

  /** Runs `fn` in one transaction (a reader turn and its reply are stored together). */
  atomically<T>(fn: () => T): T {
    return transaction(this.db, fn);
  }

  // ---- conversations ------------------------------------------------------------------------------

  /** Owner check included: another user's id reads as missing (P1). */
  get(ownerUserId: string, id: string): Conversation | null {
    const r = this.db
      .prepare(`SELECT * FROM conversations WHERE id = ? AND owner_user_id = ? AND deleted_at IS NULL`)
      .get(id, ownerUserId) as ConversationRow | undefined;
    return r ? conversationOf(r) : null;
  }

  /** Whether the id is taken by anyone (a create with another owner's id is refused without saying so). */
  exists(id: string): { owner: string; deleted: boolean } | null {
    const r = this.db.prepare(`SELECT owner_user_id, deleted_at FROM conversations WHERE id = ?`).get(id) as
      { owner_user_id: string; deleted_at: string | null } | undefined;
    return r ? { owner: r.owner_user_id, deleted: r.deleted_at !== null } : null;
  }

  create(
    ownerUserId: string,
    c: Omit<Conversation, "purpose" | "title" | "titleCustom" | "revision" | "createdAt" | "lastActivityAt"> & {
      purpose?: ConversationPurpose;
      title?: string;
    },
  ): Conversation {
    const now = this.clock.now().toISOString();
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO conversations (id, owner_user_id, kind, purpose, participants, scope, boundary_mode,
             unstarted_members, title, title_custom, revision, created_at, last_activity_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          c.id,
          ownerUserId,
          c.kind,
          c.purpose ?? "chat",
          JSON.stringify(c.participants),
          JSON.stringify(c.scope),
          c.boundaryMode,
          c.unstartedMembers,
          c.title ?? "",
          c.title ? 1 : 0,
          now,
          now,
        );
      const ins = this.db.prepare(`INSERT INTO conversation_books (conversation_id, book_id) VALUES (?, ?)`);
      for (const b of new Set(c.scope.bookIds)) ins.run(c.id, b);
    });
    return this.get(ownerUserId, c.id)!;
  }

  /** The reader's explanations for a book (CONV-47), or null before the first. */
  explanations(ownerUserId: string, bookId: string): Conversation | null {
    const r = this.db
      .prepare(
        `SELECT c.* FROM conversations c JOIN conversation_books b ON b.conversation_id = c.id
         WHERE c.owner_user_id = ? AND b.book_id = ? AND c.purpose = 'explain' AND c.deleted_at IS NULL
         ORDER BY c.created_at LIMIT 1`,
      )
      .get(ownerUserId, bookId) as ConversationRow | undefined;
    return r ? conversationOf(r) : null;
  }

  list(
    ownerUserId: string,
    f: { bookId?: string; voiceId?: string; limit?: number; before?: { at: string; id: string } } = {},
  ): Conversation[] {
    const where = [`c.owner_user_id = ?`, `c.deleted_at IS NULL`];
    const args: (string | number)[] = [ownerUserId];
    if (f.bookId) {
      where.push(`EXISTS (SELECT 1 FROM conversation_books b WHERE b.conversation_id = c.id AND b.book_id = ?)`);
      args.push(f.bookId);
    }
    if (f.before) {
      where.push(`(c.last_activity_at < ? OR (c.last_activity_at = ? AND c.id < ?))`);
      args.push(f.before.at, f.before.at, f.before.id);
    }
    const rows = this.db
      .prepare(
        `SELECT c.* FROM conversations c WHERE ${where.join(" AND ")} ORDER BY c.last_activity_at DESC, c.id DESC`,
      )
      .all(...args) as unknown as ConversationRow[];
    let out = rows.map(conversationOf);
    if (f.voiceId) out = out.filter((c) => c.participants.some((p) => p.voiceId === f.voiceId));
    return out.slice(0, f.limit ?? 50);
  }

  /** Rename or change the boundary mode, against the expected revision (SYNC-4); null on conflict. */
  update(
    ownerUserId: string,
    id: string,
    expectedRevision: number,
    patch: { title?: string; boundaryMode?: BoundaryMode },
  ): Conversation | null {
    const cur = this.get(ownerUserId, id);
    if (!cur || cur.revision !== expectedRevision) return null;
    const now = this.clock.now().toISOString();
    this.db
      .prepare(
        `UPDATE conversations SET title = ?, title_custom = ?, boundary_mode = ?, revision = revision + 1,
           last_activity_at = ? WHERE id = ? AND revision = ?`,
      )
      .run(
        patch.title ?? cur.title,
        patch.title !== undefined ? 1 : cur.titleCustom ? 1 : 0,
        patch.boundaryMode ?? cur.boundaryMode,
        now,
        id,
        expectedRevision,
      );
    return this.get(ownerUserId, id);
  }

  /** The boundary mode set by Lore itself, not by the reader against a revision they saw. */
  setBoundaryMode(id: string, mode: BoundaryMode): void {
    this.db.prepare(`UPDATE conversations SET boundary_mode = ?, revision = revision + 1 WHERE id = ?`).run(mode, id);
  }

  /** The stance a participant now speaks in: the one of its latest reply, shown in the header (PHIL-8). */
  setStance(id: string, participantId: string, stance: string): void {
    const r = this.db.prepare(`SELECT participants FROM conversations WHERE id = ?`).get(id) as
      { participants: string } | undefined;
    if (!r) return;
    const participants = (JSON.parse(r.participants) as Participant[]).map((p) =>
      p.id === participantId ? { ...p, stance } : p,
    );
    this.db.prepare(`UPDATE conversations SET participants = ? WHERE id = ?`).run(JSON.stringify(participants), id);
  }

  /** Tombstones the conversation and drops its turns' text (CONV-14). */
  delete(ownerUserId: string, id: string): boolean {
    const now = this.clock.now().toISOString();
    return transaction(this.db, () => {
      const r = this.db
        .prepare(
          `UPDATE conversations SET deleted_at = ?, revision = revision + 1 WHERE id = ? AND owner_user_id = ? AND deleted_at IS NULL`,
        )
        .run(now, id, ownerUserId);
      if (r.changes === 0) return false;
      this.db.prepare(`DELETE FROM turns WHERE conversation_id = ?`).run(id);
      return true;
    });
  }

  private touch(id: string, firstText?: string): void {
    const now = this.clock.now().toISOString();
    this.db.prepare(`UPDATE conversations SET last_activity_at = ? WHERE id = ?`).run(now, id);
    if (firstText !== undefined)
      this.db
        .prepare(
          `UPDATE conversations SET title = ? WHERE id = ? AND title_custom = 0 AND title = '' AND purpose = 'chat'`,
        )
        .run(titleFrom(firstText), id);
  }

  // ---- turns --------------------------------------------------------------------------------------

  addTurn(conversationId: string, t: NewTurn): Turn {
    const id = t.id ?? this.newId();
    const now = this.clock.now().toISOString();
    transaction(this.db, () => {
      const seq =
        (
          this.db.prepare(`SELECT MAX(seq) AS m FROM turns WHERE conversation_id = ?`).get(conversationId) as {
            m: number | null;
          }
        ).m ?? 0;
      // A new reply is the selected one: one selected reply per reader turn (one participant, M14).
      if (t.replyTo) this.db.prepare(`UPDATE turns SET selected = 0 WHERE reply_to = ?`).run(t.replyTo);
      this.db
        .prepare(
          `INSERT INTO turns (id, conversation_id, seq, client_turn_id, author, participant_id, reply_to, variant_index,
             selected, text, selection, boundary_at, boundary_mode, boundary_labels, status, stance, unit_focus,
             text_only, explain, template_version, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          conversationId,
          seq + 1,
          t.clientTurnId ?? null,
          t.author,
          t.participantId ?? null,
          t.replyTo ?? null,
          t.variantIndex ?? 0,
          t.text ?? "",
          t.selection ? JSON.stringify(t.selection) : null,
          JSON.stringify(t.boundaryAt),
          t.boundaryMode,
          JSON.stringify(t.boundaryLabels ?? {}),
          t.status,
          t.stance ?? null,
          t.unitFocus ? JSON.stringify(t.unitFocus) : null,
          t.textOnly ? 1 : 0,
          t.explain ? 1 : 0,
          t.templateVersion ?? null,
          now,
        );
      const first = t.author === "reader" && seq === 0 ? (t.text ?? "") : undefined;
      this.touch(conversationId, first);
    });
    return this.turn(id)!;
  }

  turn(id: string): Turn | null {
    const r = this.db.prepare(`SELECT * FROM turns WHERE id = ?`).get(id) as TurnRow | undefined;
    return r ? turnOf(r) : null;
  }

  byClientId(conversationId: string, clientTurnId: string): Turn | null {
    const r = this.db
      .prepare(`SELECT * FROM turns WHERE conversation_id = ? AND client_turn_id = ?`)
      .get(conversationId, clientTurnId) as TurnRow | undefined;
    return r ? turnOf(r) : null;
  }

  updateTurn(id: string, p: TurnPatch): void {
    const sets: string[] = [];
    const args: (string | number | null)[] = [];
    const json = (k: string, v: unknown): void => {
      sets.push(`${k} = ?`);
      args.push(v === null ? null : JSON.stringify(v));
    };
    const plain = (k: string, v: string | null): void => {
      sets.push(`${k} = ?`);
      args.push(v);
    };
    if (p.text !== undefined) plain("text", p.text);
    if (p.status !== undefined) plain("status", p.status);
    if (p.citations !== undefined) json("citations", p.citations);
    if (p.evidence !== undefined) json("evidence", p.evidence);
    if (p.labels !== undefined) json("labels", p.labels);
    if (p.checkEvents !== undefined) json("check_events", p.checkEvents);
    if (p.safetyEvents !== undefined) json("safety_events", p.safetyEvents);
    if (p.templateVersion !== undefined) plain("template_version", p.templateVersion);
    if (p.contextTraceId !== undefined) plain("context_trace_id", p.contextTraceId);
    if (p.usage !== undefined) json("usage", p.usage);
    if (p.model !== undefined) plain("model", p.model);
    if (p.completedAt !== undefined) plain("completed_at", p.completedAt);
    if (p.boundaryAt !== undefined) json("boundary_at", p.boundaryAt);
    if (p.boundaryMode !== undefined) plain("boundary_mode", p.boundaryMode);
    if (p.boundaryLabels !== undefined) json("boundary_labels", p.boundaryLabels);
    if (sets.length === 0) return;
    this.db.prepare(`UPDATE turns SET ${sets.join(", ")} WHERE id = ?`).run(...args, id);
  }

  /** Every live turn of a conversation, variants included, in order. */
  turns(conversationId: string): Turn[] {
    const rows = this.db
      .prepare(`SELECT * FROM turns WHERE conversation_id = ? ORDER BY seq`)
      .all(conversationId) as unknown as TurnRow[];
    return rows.map(turnOf);
  }

  /**
   * The history source for context assembly (BND-33): selected turns whose text may enter context, the
   * newest `limit`. The assembler applies B5 with each turn's stamp.
   */
  history(conversationId: string, limit: number): HistoryTurn[] {
    const all = this.turns(conversationId);
    // An exchange kept to one unit says so on its question; the answer is under the same limit.
    const only = new Map(all.filter((t) => t.unitFocus?.only).map((t) => [t.id, t.unitFocus!]));
    // A crisis exchange never goes back to a model, the reader's words included (S4, P6).
    const crisis = new Set(all.filter((t) => t.status === "crisis" && t.replyTo).map((t) => t.replyTo!));
    return all
      .filter(
        (t) =>
          t.selected &&
          t.author !== "lore" &&
          t.text &&
          !crisis.has(t.id) &&
          (t.author === "reader" || historyStatuses.has(t.status)),
      )
      .slice(-limit)
      .map((t) => ({
        id: t.id,
        speaker: t.author === "reader" ? "user" : "assistant",
        text: t.text,
        stamp: t.boundaryAt,
        ...(t.citations.length
          ? {
              cited: t.citations
                .filter((c) => !c.orphaned)
                .map((c) => ({ bookId: c.bookId, contentVersion: c.contentVersion, start: c.start, end: c.end })),
            }
          : {}),
        ...(t.author === "reader" ? {} : { evidence: t.evidence }),
        ...(only.has(t.replyTo ?? t.id) ? { only: only.get(t.replyTo ?? t.id)! } : {}),
        ...(t.labels.some((l) => l.kind === "outside-knowledge")
          ? { outside: t.labels.filter((l) => l.kind === "outside-knowledge") }
          : {}),
      }));
  }

  /** A turn still streaming in this conversation (CONV-11: one at a time). */
  inProgress(conversationId: string): Turn | null {
    const r = this.db
      .prepare(`SELECT * FROM turns WHERE conversation_id = ? AND status = 'streaming' LIMIT 1`)
      .get(conversationId) as TurnRow | undefined;
    return r ? turnOf(r) : null;
  }

  /** The latest reader turn and its replies (the selected variant last), or null. */
  latestExchange(conversationId: string): { reader: Turn; replies: Turn[] } | null {
    const all = this.turns(conversationId);
    const reader = all.filter((t) => t.author === "reader").at(-1);
    if (!reader) return null;
    return { reader, replies: all.filter((t) => t.replyTo === reader.id) };
  }

  selectVariant(conversationId: string, turnId: string): boolean {
    const t = this.turn(turnId);
    if (!t || t.conversationId !== conversationId || !t.replyTo) return false;
    transaction(this.db, () => {
      this.db
        .prepare(`UPDATE turns SET selected = 0 WHERE reply_to = ? AND COALESCE(participant_id, '') = ?`)
        .run(t.replyTo, t.participantId ?? "");
      this.db.prepare(`UPDATE turns SET selected = 1 WHERE id = ?`).run(turnId);
    });
    return true;
  }

  /** Deletes the latest exchange: the reader turn and every reply to it (CONV-14). */
  deleteLatestExchange(conversationId: string, readerTurnId: string): boolean {
    const ex = this.latestExchange(conversationId);
    if (!ex || ex.reader.id !== readerTurnId) return false;
    if (ex.replies.some((r) => r.status === "streaming")) return false;
    this.db.prepare(`DELETE FROM turns WHERE id = ? OR reply_to = ?`).run(readerTurnId, readerTurnId);
    return true;
  }

  // ---- stream events (CONV-16) --------------------------------------------------------------------

  /** Stores nothing for a turn that is gone: its conversation can be deleted while the reply is written. */
  appendEvent(turnId: string, seq: number, event: string, data: unknown): void {
    this.db
      .prepare(
        `INSERT INTO turn_events (turn_id, seq, event, data, created_at)
         SELECT id, ?, ?, ?, ? FROM turns WHERE id = ?`,
      )
      .run(seq, event, JSON.stringify(data), this.clock.now().toISOString(), turnId);
  }

  events(turnId: string, afterSeq: number): { seq: number; event: string; data: unknown }[] {
    const rows = this.db
      .prepare(`SELECT seq, event, data FROM turn_events WHERE turn_id = ? AND seq > ? ORDER BY seq`)
      .all(turnId, afterSeq) as { seq: number; event: string; data: string }[];
    return rows.map((r) => ({ seq: r.seq, event: r.event, data: JSON.parse(r.data) as unknown }));
  }

  // ---- rate limits (CONV-43) ----------------------------------------------------------------------

  hits(userId: string, sinceIso: string): number {
    return (
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM conversation_rate_hits WHERE user_id = ? AND at >= ?`)
        .get(userId, sinceIso) as { n: number }
    ).n;
  }

  oldestHitSince(userId: string, sinceIso: string): string | null {
    const r = this.db
      .prepare(`SELECT MIN(at) AS at FROM conversation_rate_hits WHERE user_id = ? AND at >= ?`)
      .get(userId, sinceIso) as { at: string | null };
    return r.at;
  }

  /** Records a turn against the rate limit; returns its row id, so a turn that never starts can take it back. */
  hit(userId: string): number {
    return Number(
      this.db
        .prepare(`INSERT INTO conversation_rate_hits (user_id, at) VALUES (?, ?)`)
        .run(userId, this.clock.now().toISOString()).lastInsertRowid,
    );
  }

  unhit(rowId: number): void {
    this.db.prepare(`DELETE FROM conversation_rate_hits WHERE rowid = ?`).run(rowId);
  }

  /** The last stream event's number for a turn (0 when none). */
  lastEventSeq(turnId: string): number {
    return (
      (this.db.prepare(`SELECT MAX(seq) AS m FROM turn_events WHERE turn_id = ?`).get(turnId) as { m: number | null })
        .m ?? 0
    );
  }

  // ---- the simulation note (CONV-34) --------------------------------------------------------------

  /** Voices whose simulation note this reader has seen. */
  noticesSeen(userId: string): Set<string> {
    const rows = this.db.prepare(`SELECT voice_id FROM voice_notices WHERE user_id = ?`).all(userId) as {
      voice_id: string;
    }[];
    return new Set(rows.map((r) => r.voice_id));
  }

  noticeSeen(userId: string, voiceId: string): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO voice_notices (user_id, voice_id, seen_at) VALUES (?, ?, ?)`)
      .run(userId, voiceId, this.clock.now().toISOString());
  }

  // ---- housekeeping -------------------------------------------------------------------------------

  /**
   * Turns a crash left streaming become failed, keeping their released text (CONV-46); stream events
   * older than a day and rate hits older than an hour go.
   */
  purge(): void {
    const now = this.clock.now();
    const day = new Date(now.getTime() - 86_400_000).toISOString();
    const hour = new Date(now.getTime() - 3_600_000).toISOString();
    this.db.prepare(`DELETE FROM turn_events WHERE created_at < ?`).run(day);
    this.db.prepare(`DELETE FROM conversation_rate_hits WHERE at < ?`).run(hour);
    this.db
      .prepare(`DELETE FROM conversations WHERE deleted_at IS NOT NULL AND deleted_at < ?`)
      .run(new Date(now.getTime() - 30 * 86_400_000).toISOString());
  }

  /** At start-up, turns left streaming by a crash end as failed with their released text (CONV-46). */
  failInterrupted(): number {
    return Number(
      this.db
        .prepare(`UPDATE turns SET status = 'failed', completed_at = ? WHERE status = 'streaming'`)
        .run(this.clock.now().toISOString()).changes,
    );
  }

  /**
   * A deleted book keeps its readers' conversations (LIB-39, P3, P4): selections and citations on it
   * become orphaned and stay in export. No new answer can be grounded on it: the book is gone from every
   * shelf, so the conversation's routes refuse.
   */
  bookDeleted(bookId: string): void {
    transaction(this.db, () => {
      for (const t of this.turnsForBook(bookId)) {
        const selection = t.selection?.bookId === bookId ? { ...t.selection, orphaned: true } : t.selection;
        const citations = t.citations.map((c) => (c.bookId === bookId ? { ...c, orphaned: true } : c));
        this.rewriteAnchors(t.id, { boundaryAt: t.boundaryAt, selection, citations });
      }
      this.db
        .prepare(
          `DELETE FROM turn_events WHERE turn_id IN (SELECT t.id FROM turns t
             JOIN conversation_books b ON b.conversation_id = t.conversation_id WHERE b.book_id = ?)`,
        )
        .run(bookId);
    });
  }

  /** Turns that touch a book, for remapping on a new content version. */
  turnsForBook(bookId: string): Turn[] {
    const rows = this.db
      .prepare(
        `SELECT t.* FROM turns t JOIN conversation_books b ON b.conversation_id = t.conversation_id WHERE b.book_id = ?`,
      )
      .all(bookId) as unknown as TurnRow[];
    return rows.map(turnOf);
  }

  /** Writes remapped stamps, selection and citations for one turn. */
  rewriteAnchors(
    id: string,
    a: { boundaryAt: BoundaryStamp[]; selection: Selection | null; citations: TurnCitation[] },
  ): void {
    this.db
      .prepare(`UPDATE turns SET boundary_at = ?, selection = ?, citations = ? WHERE id = ?`)
      .run(
        JSON.stringify(a.boundaryAt),
        a.selection ? JSON.stringify(a.selection) : null,
        JSON.stringify(a.citations),
        id,
      );
  }
}
