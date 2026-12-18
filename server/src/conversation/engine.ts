// SPDX-License-Identifier: AGPL-3.0-only
// The conversation engine (conversation §4, §6): voice listing, the conversation lifecycle and the turn
// pipeline (CONV-26). One engine serves every voice (D15): voices come from the bounded data layer and
// facet declarations, persona instructions from templates, context from the one assembly engine, and
// every word the model writes passes screened release before a reader sees it or it is stored
// (CONV-27, CONV-I1). History, boundary and selection text never come from the client (CONV-I2).
//
// The engine has no genre, book or character branches (CONV-I6). M14 ships the book voice; character
// voices (M18) and the author voice (M22) join through `voiceDeclarations`.
import { comparePoints, type Locator, type Point } from "@lore/api";
import type { BoundedData, Voice } from "../boundary/layer.ts";
import { stampOf } from "../boundary/layer.ts";
import { withholdMessage, regenerateInstruction } from "../boundary/screen.ts";
import type { Boundary, BoundaryMode, BoundaryService, PositionHint } from "../boundary/service.ts";
import { boundaryModes } from "../boundary/service.ts";
import type { Assembler, Assembly, Rules } from "../context/assemble.ts";
import { ContextError } from "../context/assemble.ts";
import { recipes } from "../context/recipes.ts";
import type { TraceStore } from "../context/traces.ts";
import type { Clock } from "../determinism.ts";
import type { Logger } from "../log/logger.ts";
import type { ProviderLayer } from "../ai/layer.ts";
import { AiError, turnScope, type Part, type TurnScope } from "../ai/types.ts";
import type { BudgetView } from "../ai/budget.ts";
import type { CallRecords } from "../ai/records.ts";
import { crisisMatch, crisisMessage } from "./crisis.ts";
import { composePersona, templateVersion, type Templates } from "./persona.ts";
import { exportJson, exportMarkdown } from "./export.ts";
import { Release, type ReleaseEvent, type ReleaseHit } from "./release.ts";
import {
  type CheckEvent,
  type Conversation,
  type ConversationStore,
  type Participant,
  type Selection,
  type Turn,
  type TurnCitation,
  type TurnLabel,
  type TurnStatus,
} from "./store.ts";

/** A turn scope with the reply id it was made for and the controller that stops it. */
type TurnRun = TurnScope & { turnId: string; abort: AbortController };

// ---- errors ------------------------------------------------------------------------------------------

export type ConversationErrorCode =
  | "not-found"
  | "voice-unavailable"
  | "no-provider"
  | "budget-exhausted"
  | "rate-limited"
  | "turn-in-progress"
  | "input-too-long"
  | "too-many-participants"
  | "selection-outside-boundary"
  | "selection-invalid"
  | "capability-missing"
  | "budget-refused"
  | "boundary-unavailable"
  | "not-latest"
  | "conflict"
  | "position-unresolvable";

export class ConversationError extends Error {
  readonly code: ConversationErrorCode;
  readonly data: Record<string, unknown>;
  constructor(code: ConversationErrorCode, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.name = "ConversationError";
    this.code = code;
    this.data = data;
  }
}

// ---- voices ------------------------------------------------------------------------------------------

/**
 * A facet's voice declaration (facet contract part 5, CONV-2): which identity kind a bounded voice is,
 * its stances, persona plan and policy flags. The engine reads only these; it never inspects genre.
 */
export interface VoiceDeclaration {
  identity: string;
  stances: string[];
  defaultStance: string;
  description: string;
  persona: { snapshots: { kind: string; subjectId: string; required?: boolean }[]; facts: { entityIds?: string[] }[] };
  policies: { political?: boolean; realPerson?: boolean; outsideKnowledge?: boolean };
}

/** Declarations for the voices M14 serves: the book voice for every readable book (CONV-9). */
export function bookVoiceDeclaration(v: Voice): VoiceDeclaration | null {
  if (v.kind !== "book") return null;
  return {
    identity: "book",
    stances: ["conversation", "tutor"],
    defaultStance: "conversation",
    description: "Ask the book about what you have read so far.",
    persona: { snapshots: [], facts: [] },
    policies: { outsideKnowledge: true },
  };
}

export interface VoiceListing {
  id: string;
  bookId: string;
  displayName: string;
  identityKind: string;
  stances: string[];
  defaultStance: string;
  description: string;
  simulationLabel: string;
  available: boolean;
  /** Why the voice cannot answer now: `no-provider`. */
  unavailableReason: string | null;
  /** Grounding is lexical only until the book is searchable (BND-39). */
  degraded: string[];
}

export const simulationLabel = "AI simulation";

// ---- header ------------------------------------------------------------------------------------------

export interface BookHeader {
  bookId: string;
  label: string;
  kind: string;
  policy: string;
  signpostForward: boolean;
  /**
   * When the page on screen reaches past what can be used (past the frontier plus one screen's tolerance,
   * BND-2): the place answers stop at, so the client can say which part of the page counts.
   */
  pageUsableTo?: Locator;
}

export interface Header {
  mode: BoundaryMode;
  books: BookHeader[];
  /** The overrides the policy allows (B8, CONV-33); `whole` on a progressive or per-unit book needs confirmation. */
  overrides: { mode: BoundaryMode; confirm: boolean }[];
  simulationLabel: string;
}

/** Where the page on screen was cut short, per book, for the header (see BookHeader.pageUsableTo). */
const clipped = new WeakMap<Boundary, Record<string, Locator>>();

export function headerOf(b: Boundary): Header {
  const clip = clipped.get(b) ?? {};
  const overrides: Header["overrides"] = [{ mode: "follow", confirm: false }];
  const behind = b.books.some((e) => comparePoints(e.readerPoint, e.frontier) < 0);
  if (behind || b.mode === "furthest") overrides.push({ mode: "furthest", confirm: false });
  const progressive = b.books.some((e) => e.policyApplied !== "open");
  overrides.push({ mode: "whole", confirm: progressive && b.mode !== "whole" });
  if (b.books.some((e) => e.policyApplied === "open") || b.mode === "up-to-here")
    overrides.push({ mode: "up-to-here", confirm: false });
  return {
    mode: b.mode,
    books: b.books.map((e) => ({
      bookId: e.bookId,
      label: e.label,
      kind: e.kind,
      policy: e.policyApplied,
      signpostForward: e.signpostForward,
      ...(clip[e.bookId] ? { pageUsableTo: clip[e.bookId] } : {}),
    })),
    overrides,
    simulationLabel,
  };
}

/** The header label per book, kept on each turn for the "read on" divider (CONV-30). */
function labelsOf(b: Boundary): Record<string, string> {
  return Object.fromEntries(b.books.map((e) => [e.bookId, e.label]));
}

/** What the reader has read, for the boundary statement (CONV-3e), or null when every book is whole. */
function progressOf(b: Boundary): string | null {
  if (b.books.every((e) => e.kind === "whole")) return null;
  const labels = b.books.map((e) =>
    e.label.startsWith("Grounded to ") ? `up to ${e.label.slice("Grounded to ".length)}` : "only part of the book",
  );
  return labels.join("; ");
}

/** The reader route's `range` parameter: `<blockId>.<offset>,<blockId>.<offset>` (WEB-29). */
export function rangeParam(r: { start: Locator; end: Locator }): string {
  return encodeURIComponent(`${r.start.blockId}.${r.start.offset},${r.end.blockId}.${r.end.offset}`);
}

// ---- stream events ------------------------------------------------------------------------------------

export interface TurnEvent {
  /** Per turn, increasing: the SSE event id for resuming (CONV-16). */
  id: number;
  event: "boundary" | "voice" | "text" | "citation" | "label" | "reset" | "safety" | "error" | "done";
  data: Record<string, unknown>;
}

export interface SendInput {
  clientTurnId: string;
  text: string;
  /** A range in the book's current version; re-resolved from canonical text (CONV-17). */
  selection?: { bookId: string; start: Locator; end: Locator };
  /** The reader's visible range now, so "the page on screen" is in bounds (BND-1). */
  position?: PositionHint;
}

export interface EngineDeps {
  store: ConversationStore;
  boundary: BoundaryService;
  bounded: BoundedData;
  assembler: Assembler;
  ai: ProviderLayer;
  /** Call records, to price a turn from every call it made (AI-19). */
  records: Pick<CallRecords, "costOf">;
  traces: TraceStore;
  templates: Templates;
  clock: Clock;
  log: Logger;
  limits: { turnsPerMinute: number; turnsPerHour: number; maxInputChars: number; maxParticipants: number };
  /** Instance settings: crisis resources (S4) and whether outside knowledge may be offered (G3). */
  crisisResources: () => string;
  outsideKnowledge: () => boolean;
  /** Library metadata: the book's title, for naming the voice. */
  bookTitle: (bookId: string) => string;
  /** Canonical-text locator conversion (no text): reader locators to points and back. */
  /** Whether the user can still open the book (shelf access, BND-7); checked as an answer streams. */
  canAccess: (userId: string, bookId: string) => boolean;
  /** A place in the current content version as its block's own position (apparatus not rounded, B6). */
  toPoint: (bookId: string, loc: Locator) => Point;
  /** The page on screen in the current content version, or null when it does not resolve there. */
  hintPoints: (hint: PositionHint) => { start: Point; end: Point } | null;
  toLocator: (bookId: string, p: Point, version: string) => Locator | null;
  searchable: (bookId: string) => boolean;
  /** The instance budget (RL3): the pre-check refuses a turn that cannot fit. */
  budget: () => BudgetView;
  voiceDeclarations?: (v: Voice) => VoiceDeclaration | null;
  /** The activity log (SRV-39a): metadata only. */
  onTurn?: (e: {
    userId: string;
    bookIds: string[];
    voiceId: string;
    conversationId: string;
    cost: number | null;
  }) => void;
}

interface ActiveTurn {
  abort: AbortController;
  listeners: Set<(e: TurnEvent) => void>;
  done: Promise<void>;
}

/** Attempt outcome of one screened generation. */
interface AttemptResult {
  status: TurnStatus;
  hit: ReleaseHit | null;
  finishReason: string | null;
  model: string | null;
  usage: { inputTokens: number; outputTokens: number };
  error: { code: string; message: string } | null;
}

type Prepared = Extract<Awaited<ReturnType<ConversationEngine["prepare"]>>, { crisis: false }>;

export class ConversationEngine {
  private readonly d: EngineDeps;
  private readonly active = new Map<string, ActiveTurn>();

  constructor(d: EngineDeps) {
    this.d = d;
  }

  private declarationOf(v: Voice): VoiceDeclaration | null {
    return (this.d.voiceDeclarations ?? bookVoiceDeclaration)(v);
  }

  private resolve(
    userId: string,
    c: Pick<Conversation, "scope" | "boundaryMode" | "unstartedMembers">,
    hint?: PositionHint,
  ): Boundary {
    // A supplied page that does not resolve is refused, never answered from the stored position instead;
    // an absent one keeps the stored range (CONV-17, BND-34).
    const page = hint ? this.d.hintPoints(hint) : null;
    if (hint && (!c.scope.bookIds.includes(hint.bookId) || !page))
      throw new ConversationError("position-unresolvable", "the page on screen could not be found in this book");
    let b: Boundary;
    try {
      b = this.d.boundary.resolve(
        userId,
        { bookIds: c.scope.bookIds },
        c.boundaryMode,
        { unstartedMembers: c.unstartedMembers },
        hint,
      );
    } catch (e) {
      throw new ConversationError("boundary-unavailable", (e as Error).message, { cause: e });
    }
    const e = hint && page ? b.books.find((x) => x.bookId === hint.bookId) : undefined;
    if (e && page && e.kind !== "whole" && comparePoints(page.end, e.readerPoint) > 0) {
      const at = this.d.toLocator(e.bookId, e.readerPoint, e.contentVersion);
      if (at) clipped.set(b, { [e.bookId]: at });
    }
    return b;
  }

  private providerReason(): string | null {
    const a = this.d.ai.available("chat");
    return a.ok ? null : "no-provider";
  }

  // ---- voices (CONV-7 to CONV-9) ----------------------------------------------------------------------

  /** The voices available under the resolved boundary, and the header (CONV-7, CONV-I4). */
  listVoices(
    userId: string,
    bookIds: string[],
    mode: BoundaryMode,
    hint?: PositionHint,
  ): { header: Header; voices: VoiceListing[] } {
    const b = this.resolve(userId, { scope: { bookIds }, boundaryMode: mode, unstartedMembers: "signpost" }, hint);
    const reason = this.providerReason();
    const voices: VoiceListing[] = [];
    for (const v of this.d.bounded.voices(b)) {
      const decl = this.declarationOf(v);
      if (!decl) continue;
      voices.push({
        id: v.id,
        bookId: v.bookId,
        displayName: v.kind === "book" ? this.d.bookTitle(v.bookId) : v.name,
        identityKind: decl.identity,
        stances: decl.stances,
        defaultStance: decl.defaultStance,
        description: decl.description,
        simulationLabel,
        available: reason === null,
        unavailableReason: reason,
        degraded: this.d.searchable(v.bookId) ? [] : ["lexical-only"],
      });
    }
    return { header: headerOf(b), voices };
  }

  // ---- lifecycle (CONV-10, CONV-14, CONV-15) --------------------------------------------------------

  create(
    userId: string,
    input: {
      id: string;
      participants: { voiceId: string; stance?: string }[];
      bookIds: string[];
      boundaryMode: BoundaryMode;
    },
  ): { conversation: Conversation; header: Header } {
    const existing = this.d.store.exists(input.id);
    if (existing) {
      // A retried create returns the same record; another owner's id reads as missing (SYNC-3).
      const mine = existing.owner === userId && !existing.deleted ? this.d.store.get(userId, input.id) : null;
      if (!mine) throw new ConversationError("conflict", "that id is taken");
      return { conversation: mine, header: headerOf(this.resolve(userId, mine)) };
    }
    if (input.participants.length === 0 || input.participants.length > this.d.limits.maxParticipants)
      throw new ConversationError("too-many-participants", "too many voices for one conversation", {
        max: this.d.limits.maxParticipants,
      });
    if (input.participants.length > 1)
      throw new ConversationError("too-many-participants", "compare and ensembles come after the first release", {
        max: 1,
      });
    if (!boundaryModes.includes(input.boundaryMode)) throw new ConversationError("conflict", "unknown boundary mode");
    const c = {
      scope: { bookIds: [...new Set(input.bookIds)] },
      boundaryMode: input.boundaryMode,
      unstartedMembers: "signpost" as const,
    };
    const b = this.resolve(userId, c);
    const voices = this.d.bounded.voices(b);
    const participants: Participant[] = input.participants.map((p, i) => {
      const v = voices.find((x) => x.id === p.voiceId);
      const decl = v ? this.declarationOf(v) : null;
      if (!v || !decl) throw new ConversationError("voice-unavailable", "that voice is not available here");
      const stance = p.stance ?? decl.defaultStance;
      if (!decl.stances.includes(stance))
        throw new ConversationError("voice-unavailable", "that stance is not offered for this voice");
      return { id: `p${i + 1}`, voiceId: v.id, identity: { kind: decl.identity, ref: v.entityId ?? v.bookId }, stance };
    });
    const conversation = this.d.store.create(userId, { id: input.id, kind: "single", participants, ...c });
    return { conversation, header: headerOf(b) };
  }

  get(userId: string, id: string): Conversation {
    const c = this.d.store.get(userId, id);
    if (!c) throw new ConversationError("not-found", "no such conversation");
    return c;
  }

  /**
   * The transcript under the current boundary (CONV-29 to CONV-31): turns stamped past it are collapsed
   * and carry no text unless `includeLater` (display only, after a warning; never back into context).
   */
  transcript(userId: string, id: string, opts: { includeLater?: boolean; position?: PositionHint } = {}) {
    const c = this.get(userId, id);
    const b = this.resolve(userId, c, opts.position);
    const turns = this.d.store.turns(c.id);
    const view = turns.map((t) => {
      const collapsed = !this.d.bounded.containsStamp(b, t.boundaryAt);
      return this.turnView(t, collapsed && !opts.includeLater, collapsed);
    });
    const hidden = view.filter((t) => t.collapsed).length;
    const banners: { kind: string; label: string; hidden?: number }[] = [];
    if (hidden > 0) banners.push({ kind: "gone-back", label: b.books[0]?.label ?? "", hidden });
    const last = turns.filter((t) => this.d.bounded.containsStamp(b, t.boundaryAt)).at(-1);
    if (last && this.movedOn(b, last)) banners.push({ kind: "read-on", label: b.books[0]?.label ?? "" });
    return {
      conversation: c,
      header: headerOf(b),
      turns: view,
      banners,
      active: this.d.store.inProgress(c.id)?.id ?? null,
    };
  }

  /** Whether the reader has read on since a turn: it is still in bounds and the boundary label changed (CONV-30). */
  private movedOn(b: Boundary, t: Turn): boolean {
    return b.books.some((e) => {
      const was = t.boundaryLabels[e.bookId];
      return was !== undefined && was !== e.label && e.kind !== "whole";
    });
  }

  private locatorRange(
    bookId: string,
    version: string,
    start: Point,
    end: Point,
  ): { start: Locator; end: Locator } | null {
    const s = this.d.toLocator(bookId, start, version);
    const e = this.d.toLocator(bookId, end, version);
    return s && e ? { start: s, end: e } : null;
  }

  turnView(t: Turn, hideText: boolean, collapsed: boolean) {
    return {
      id: t.id,
      author: t.author,
      participantId: t.participantId,
      replyTo: t.replyTo,
      variantIndex: t.variantIndex,
      selected: t.selected,
      status: t.status,
      collapsed,
      text: hideText ? null : t.text,
      selection:
        hideText || !t.selection
          ? null
          : {
              bookId: t.selection.bookId,
              range: this.locatorRange(
                t.selection.bookId,
                t.selection.contentVersion,
                t.selection.start,
                t.selection.end,
              ),
              exact: t.selection.exact,
              orphaned: t.selection.orphaned === true,
            },
      citations: hideText ? [] : t.citations.map((c) => this.citationView(c)),
      labels: hideText ? [] : t.labels,
      boundaryMode: t.boundaryMode,
      simulationLabel: t.author === "voice" ? simulationLabel : null,
      createdAt: t.createdAt,
    };
  }

  citationView(c: TurnCitation) {
    return {
      handle: c.handle,
      bookId: c.bookId,
      range: c.orphaned ? null : this.locatorRange(c.bookId, c.contentVersion, c.start, c.end),
      labels: c.labels,
      text: c.text,
      orphaned: c.orphaned === true,
    };
  }

  /** Conversations with B5-safe previews (CONV-15), newest activity first. */
  list(userId: string, f: { bookId?: string; voiceId?: string; limit?: number; before?: { at: string; id: string } }) {
    return this.d.store.list(userId, f).map((c) => ({ conversation: c, preview: this.preview(userId, c) }));
  }

  /** Rename, or change the boundary mode (CONV-33), against the expected revision. */
  update(userId: string, id: string, expectedRevision: number, patch: { title?: string; boundaryMode?: BoundaryMode }) {
    this.get(userId, id);
    if (patch.boundaryMode !== undefined && !boundaryModes.includes(patch.boundaryMode))
      throw new ConversationError("conflict", "unknown boundary mode");
    const c = this.d.store.update(userId, id, expectedRevision, patch);
    if (!c)
      throw new ConversationError("conflict", "the conversation changed; reload it", { current: this.get(userId, id) });
    return { conversation: c, header: headerOf(this.resolve(userId, c)) };
  }

  delete(userId: string, id: string): void {
    const c = this.get(userId, id);
    const active = this.d.store.inProgress(c.id);
    if (active) this.active.get(active.id)?.abort.abort();
    this.d.store.delete(userId, id);
  }

  selectVariant(userId: string, id: string, turnId: string): void {
    const c = this.get(userId, id);
    if (!this.d.store.selectVariant(c.id, turnId)) throw new ConversationError("not-found", "no such reply");
  }

  /** Deletes the latest exchange, given its reader turn (CONV-14). */
  deleteExchange(userId: string, id: string, readerTurnId: string): void {
    const c = this.get(userId, id);
    if (!this.d.store.deleteLatestExchange(c.id, readerTurnId))
      throw new ConversationError("not-latest", "only the latest exchange can be deleted, once its reply has ended");
  }

  /** One conversation as Markdown or JSON (§7 export); collapsed turns are included and marked. */
  exportOne(userId: string, id: string, format: "markdown" | "json"): string {
    const c = this.get(userId, id);
    let b: Boundary | null = null;
    try {
      b = this.resolve(userId, c);
    } catch {
      b = null;
    }
    const turns = this.d.store.turns(c.id).map((turn) => {
      const links: Record<number, string> = {};
      for (const ct of turn.citations) {
        const r = ct.orphaned ? null : this.locatorRange(ct.bookId, ct.contentVersion, ct.start, ct.end);
        if (r) links[ct.handle] = `/read/${ct.bookId}?range=${rangeParam(r)}`;
      }
      return { turn, collapsed: !b || !this.d.bounded.containsStamp(b, turn.boundaryAt), links };
    });
    const voiceNames = Object.fromEntries(
      c.participants.map((p) => [p.id, p.identity.kind === "book" ? this.d.bookTitle(p.identity.ref) : p.voiceId]),
    );
    const x = { conversation: c, voiceNames, turns, simulationLabel };
    return format === "json" ? JSON.stringify(exportJson(x), null, 2) : exportMarkdown(x);
  }

  /** The B5-safe preview line for the list (CONV-15). */
  preview(userId: string, c: Conversation): { text: string | null; later: boolean } {
    const last = this.d.store
      .turns(c.id)
      .filter((t) => t.selected)
      .at(-1);
    if (!last) return { text: null, later: false };
    let b: Boundary;
    try {
      b = this.resolve(userId, c);
    } catch {
      return { text: null, later: true };
    }
    if (!this.d.bounded.containsStamp(b, last.boundaryAt)) return { text: null, later: true };
    return { text: last.text.slice(0, 140), later: false };
  }

  // ---- the turn pipeline (CONV-26) --------------------------------------------------------------------

  private rateCheck(userId: string): void {
    const now = this.d.clock.now().getTime();
    const windows = [
      { ms: 60_000, max: this.d.limits.turnsPerMinute },
      { ms: 3_600_000, max: this.d.limits.turnsPerHour },
    ];
    for (const w of windows) {
      const since = new Date(now - w.ms).toISOString();
      if (this.d.store.hits(userId, since) >= w.max) {
        const oldest = this.d.store.oldestHitSince(userId, since)!;
        const retryAt = new Date(new Date(oldest).getTime() + w.ms).toISOString();
        throw new ConversationError("rate-limited", "too many turns; try again soon", { retryAt });
      }
    }
  }

  /** The budget pre-check with a turn cost estimate (RL3, CONV-44); returns the user's input limit. */
  private budgetCheck(): number | undefined {
    let model;
    try {
      model = this.d.ai.capabilities("chat");
    } catch {
      throw new ConversationError("no-provider", "no chat model is set up");
    }
    const budget = this.d.budget();
    if (!budget.enabled) return undefined;
    const maxOut = Math.min(recipes.chat.budget.maxOutputTokens, model.maxOutput);
    const est = this.d.ai.estimate([{ role: "chat", calls: 1, inputTokens: 2000, outputTokens: maxOut }]);
    const left = budget.limit - budget.spent - budget.reserved;
    if (est.unknownPrices.length > 0 || est.mid > left)
      throw new ConversationError("budget-exhausted", "the AI budget is used up", {
        budget: "instance",
        resetsAt: budget.resetsAt,
        raisedBy: "admin",
      });
    const p = model.prices;
    if (!p.input || p.input <= 0) return undefined;
    const leftMicros = left * 1_000_000 - maxOut * (p.output ?? 0);
    return Math.max(0, Math.floor(leftMicros / p.input));
  }

  private selectionOf(b: Boundary, s: SendInput["selection"]): Selection | null {
    if (!s) return null;
    if (!b.books.some((e) => e.bookId === s.bookId))
      throw new ConversationError("selection-invalid", "that passage is not in this conversation's books");
    let start: Point;
    let end: Point;
    try {
      start = this.d.toPoint(s.bookId, s.start);
      end = this.d.toPoint(s.bookId, s.end);
    } catch {
      throw new ConversationError("selection-invalid", "that passage could not be found");
    }
    const r = this.d.bounded.selection(b, s.bookId, { start, end });
    if (!r) throw new ConversationError("selection-outside-boundary", "that passage is past where you've read");
    if (!r.text) throw new ConversationError("selection-invalid", "that passage is empty");
    return { bookId: s.bookId, contentVersion: r.contentVersion, start, end, exact: r.text.slice(0, 2000) };
  }

  /**
   * Steps 1 to 9 of the pipeline: everything that can fail before a model call, as a typed error with no
   * turn stored. History is read before the new turn is stored, so it holds only earlier turns.
   */
  private async prepare(
    userId: string,
    c: Conversation,
    input: SendInput,
    opts: { regenerate?: boolean; turn: TurnScope },
  ) {
    // 2. Input cap, one turn at a time, rate limit and budget pre-check (CONV-43 to CONV-45, RL3).
    if (!opts.regenerate && (input.text.length > this.d.limits.maxInputChars || !input.text.trim()))
      throw new ConversationError("input-too-long", "that message is empty or too long", {
        max: this.d.limits.maxInputChars,
      });
    if (this.d.store.inProgress(c.id))
      throw new ConversationError("turn-in-progress", "a reply is still being written");
    this.rateCheck(userId);
    // 3. The input safety screen comes before any model call (S4).
    const crisis = crisisMatch(input.text);
    // 4. The boundary per book in scope (B1, B2, B7, B12).
    const b = this.resolve(userId, c, input.position);
    // 5. Availability and policy for the replying participant (B9).
    const p = c.participants[0]!;
    const voice = this.d.bounded.voices(b).find((v) => v.id === p.voiceId);
    const decl = voice ? this.declarationOf(voice) : null;
    if (!voice || !decl) throw new ConversationError("voice-unavailable", "that voice is not available here");
    // 6. The selection, re-resolved from canonical text (CONV-17, CONV-18).
    const selection = this.selectionOf(b, input.selection);
    if (crisis) return { crisis: true as const, b, p, selection };
    const userMaxInputTokens = this.budgetCheck();
    // 7 to 9. Persona instructions, then history and context through the one assembly engine (B3, B5, B10).
    const title = this.d.bookTitle(voice.bookId);
    const outsideAllowed = !!decl.policies.outsideKnowledge && this.d.outsideKnowledge();
    const rules: Rules = composePersona(this.d.templates, {
      identity: decl.identity,
      voiceName: voice.kind === "book" ? `the book itself, ${title}` : `${voice.name}, from ${title}`,
      title,
      stance: p.stance,
      progress: progressOf(b),
      policies: { ...decl.policies, outsideKnowledge: outsideAllowed },
    });
    let assembly: Assembly;
    try {
      assembly = await this.d.assembler.assemble({
        voice: { id: voice.id, identity: decl.identity, stance: p.stance, persona: decl.persona },
        rules,
        boundary: b,
        question: input.text,
        ...(selection ? { selection: { bookId: selection.bookId, start: selection.start, end: selection.end } } : {}),
        conversationId: c.id,
        recipe: selection ? recipes.passage : recipes.chat,
        ...(userMaxInputTokens !== undefined ? { userMaxInputTokens } : {}),
        turn: opts.turn,
      });
    } catch (e) {
      if (e instanceof ContextError) throw new ConversationError(e.code, e.message);
      throw e;
    }
    // Outside-knowledge blocks are never spoken by a character, person or author identity (CONV-41).
    const keepOutside = outsideAllowed && decl.identity === "book";
    return {
      crisis: false as const,
      b,
      p,
      voice,
      decl,
      selection,
      assembly,
      version: templateVersion(rules),
      keepOutside,
    };
  }

  /**
   * Sends a reader turn (CONV-11) and streams the reply. Runs steps 1 to 9 before anything is stored;
   * their failures throw ConversationError. Then the reader turn and the reply turn are stored (the
   * reply before its first text) and the reply streams through screened release. The generation goes on
   * if the client disconnects (CONV-16); listeners receive events as they are released.
   */
  async send(
    userId: string,
    conversationId: string,
    input: SendInput,
  ): Promise<{ turnId: string; events: AsyncIterable<TurnEvent> }> {
    const c = this.get(userId, conversationId);
    const again = this.d.store.byClientId(c.id, input.clientTurnId);
    if (again) {
      // An idempotent retry: replay the reply's stream (CONV-11).
      const reply = this.d.store.turns(c.id).find((t) => t.replyTo === again.id && t.selected);
      if (!reply) throw new ConversationError("conflict", "that turn was already sent");
      return { turnId: reply.id, events: this.resume(userId, reply.id, 0) };
    }
    const turn = this.turnOf(userId);
    const prep = await this.prepare(userId, c, input, { turn });
    this.d.store.hit(userId);
    const stamp = stampOf(prep.b);
    const reader = this.d.store.addTurn(c.id, {
      author: "reader",
      clientTurnId: input.clientTurnId,
      text: input.text,
      selection: prep.selection,
      boundaryAt: stamp,
      boundaryMode: c.boundaryMode,
      status: "complete",
      boundaryLabels: labelsOf(prep.b),
    });
    if (prep.crisis) return this.crisisReply(userId, c, reader, prep.b);
    return this.startReply(userId, c, reader, prep, 0, turn);
  }

  /** Regenerates the latest voice reply as a new variant, with a fresh boundary (CONV-13). */
  async regenerate(
    userId: string,
    conversationId: string,
    replyTurnId: string,
    position?: PositionHint,
  ): Promise<{ turnId: string; events: AsyncIterable<TurnEvent> }> {
    const c = this.get(userId, conversationId);
    const ex = this.d.store.latestExchange(c.id);
    const target = ex?.replies.find((r) => r.id === replyTurnId);
    if (!ex || !target || target.author !== "voice")
      throw new ConversationError("not-latest", "only the latest reply can be regenerated");
    const input: SendInput = {
      clientTurnId: "",
      text: ex.reader.text,
      ...(position ? { position } : {}),
      ...(ex.reader.selection
        ? (() => {
            const s = ex.reader.selection;
            const start = this.d.toLocator(s.bookId, s.start, s.contentVersion);
            const end = this.d.toLocator(s.bookId, s.end, s.contentVersion);
            return start && end ? { selection: { bookId: s.bookId, start, end } } : {};
          })()
        : {}),
    };
    const turn = this.turnOf(userId);
    const prep = await this.prepare(userId, c, input, { regenerate: true, turn });
    if (prep.crisis) return this.crisisReply(userId, c, ex.reader, prep.b);
    this.d.store.hit(userId);
    const variant = Math.max(...ex.replies.map((r) => r.variantIndex)) + 1;
    return this.startReply(userId, c, ex.reader, prep, variant, turn);
  }

  /**
   * One turn as one unit of accounting (AI-19, AI-20): the reply's id is allocated before context assembly,
   * so question classification, retrieval and generation carry the same payer, turn id and cancel signal.
   */
  private turnOf(userId: string): TurnRun {
    const abort = new AbortController();
    const turnId = this.d.store.newId();
    return { ...turnScope({ payerUserId: userId, turnId, signal: abort.signal }), turnId, abort };
  }

  /** Stops a reply: cancels the provider stream and keeps the released text (CONV-12). */
  stop(userId: string, conversationId: string, turnId: string): boolean {
    this.get(userId, conversationId);
    const a = this.active.get(turnId);
    if (!a) return false;
    a.abort.abort();
    return true;
  }

  /** Waits for a turn's generation to end (tests and shutdown). */
  async settled(turnId: string): Promise<void> {
    await this.active.get(turnId)?.done;
  }

  /** Every released event after `after`, then live ones until the turn ends (CONV-16). */
  async *resume(userId: string, turnId: string, after: number): AsyncGenerator<TurnEvent> {
    const t = this.d.store.turn(turnId);
    if (!t || !this.d.store.get(userId, t.conversationId)) throw new ConversationError("not-found", "no such turn");
    const queue: TurnEvent[] = [];
    let wake: (() => void) | null = null;
    const a = this.active.get(turnId);
    const listener = (e: TurnEvent): void => {
      queue.push(e);
      wake?.();
    };
    a?.listeners.add(listener);
    try {
      let last = after;
      for (const e of this.d.store.events(turnId, after)) {
        last = e.seq;
        yield { id: e.seq, event: e.event as TurnEvent["event"], data: e.data as Record<string, unknown> };
      }
      if (!a) return;
      for (;;) {
        while (queue.length) {
          const e = queue.shift()!;
          if (e.id <= last) continue;
          last = e.id;
          yield e;
          if (e.event === "done") return;
        }
        if (!this.active.has(turnId)) return;
        await new Promise<void>((r) => {
          wake = r;
        });
        wake = null;
      }
    } finally {
      a?.listeners.delete(listener);
    }
  }

  private crisisReply(
    userId: string,
    c: Conversation,
    reader: Turn,
    b: Boundary,
  ): { turnId: string; events: AsyncIterable<TurnEvent> } {
    const resources = this.d.crisisResources();
    const msg = crisisMessage(resources);
    const t = this.d.store.addTurn(c.id, {
      author: "lore",
      replyTo: reader.id,
      text: msg,
      boundaryAt: stampOf(b),
      boundaryMode: c.boundaryMode,
      status: "crisis",
      boundaryLabels: labelsOf(b),
    });
    this.d.store.updateTurn(t.id, {
      safetyEvents: [{ kind: "crisis" }],
      completedAt: this.d.clock.now().toISOString(),
    });
    let seq = 0;
    const put = (event: TurnEvent["event"], data: Record<string, unknown>): void => {
      seq++;
      this.d.store.appendEvent(t.id, seq, event, data);
    };
    put("boundary", { header: headerOf(b), readerTurnId: reader.id });
    put("safety", { kind: "crisis", turnId: t.id, message: msg, resources, from: "lore" });
    put("done", {
      turns: [
        { id: reader.id, status: "complete" },
        { id: t.id, status: "crisis" },
      ],
    });
    return { turnId: t.id, events: this.resume(userId, t.id, 0) };
  }

  private startReply(
    userId: string,
    c: Conversation,
    reader: Turn,
    prep: Prepared,
    variant: number,
    turn: TurnRun,
  ): { turnId: string; events: AsyncIterable<TurnEvent> } {
    const reply = this.d.store.addTurn(c.id, {
      id: turn.turnId,
      author: "voice",
      participantId: prep.p.id,
      replyTo: reader.id,
      variantIndex: variant,
      boundaryAt: stampOf(prep.b),
      boundaryMode: c.boundaryMode,
      status: "streaming",
      templateVersion: prep.version,
      boundaryLabels: labelsOf(prep.b),
    });
    const active: ActiveTurn = { abort: turn.abort, listeners: new Set(), done: Promise.resolve() };
    this.active.set(reply.id, active);
    active.done = this.generate(userId, c, reader, reply, prep, active)
      .catch((e: unknown) => this.d.log.error("turn failed", { turnId: reply.id, error: (e as Error).message }))
      .finally(() => {
        this.active.delete(reply.id);
        for (const l of active.listeners) l({ id: Number.MAX_SAFE_INTEGER, event: "done", data: {} });
      });
    return { turnId: reply.id, events: this.resume(userId, reply.id, 0) };
  }

  /** Steps 8 to 12 for one reply. */
  private async generate(
    userId: string,
    c: Conversation,
    reader: Turn,
    reply: Turn,
    prep: Prepared,
    active: ActiveTurn,
  ): Promise<void> {
    let seq = 0;
    const emit = (event: TurnEvent["event"], data: Record<string, unknown>): void => {
      seq++;
      this.d.store.appendEvent(reply.id, seq, event, data);
      const e = { id: seq, event, data };
      for (const l of active.listeners) l(e);
    };
    const base = { participantId: prep.p.id, turnId: reply.id };
    emit("boundary", { header: headerOf(prep.b), readerTurnId: reader.id });
    emit("voice", { ...base, phase: "start", simulationLabel });

    const finish = (status: TurnStatus, patch: Parameters<ConversationStore["updateTurn"]>[1] = {}): void => {
      this.d.store.updateTurn(reply.id, { status, completedAt: this.d.clock.now().toISOString(), ...patch });
    };

    const assembly = prep.assembly;
    const traceId = this.d.traces.save(userId, assembly, { turnId: reply.id });
    this.d.store.updateTurn(reply.id, { contextTraceId: traceId });

    // 10 and 11. Provider stream through screened release; one regeneration on a hit, then withhold (BND-27).
    const checks: CheckEvent[] = [];
    let released = "";
    let citations: TurnCitation[] = [];
    let labels: TurnLabel[] = [];
    let result: AttemptResult | null = null;
    const usage = { inputTokens: 0, outputTokens: 0 };
    let model: string | null = null;
    let lost = false;
    for (const attempt of [0, 1] as const) {
      const newScreen = this.d.bounded.screen(prep.b);
      const rel = new Release({
        bounded: this.d.bounded,
        boundary: prep.b,
        citationMap: assembly.citationMap,
        outsideAllowed: prep.keepOutside,
        screen: newScreen ? newScreen() : null,
      });
      citations = [];
      labels = [];
      const parts: Part[] =
        attempt === 0 ? assembly.parts : [...assembly.parts, { kind: "system", text: regenerateInstruction }];
      const onEvents = (evs: ReleaseEvent[]): void => {
        // Losing access to a book in scope mid-answer (a shelf change, a book made private) ends the
        // answer: nothing more is released, and what was released is retracted (B3, D26).
        if (lost) return;
        if (!c.scope.bookIds.every((id) => this.d.canAccess(userId, id))) {
          lost = true;
          active.abort.abort();
          return;
        }
        for (const ev of evs) {
          if (ev.type === "text") {
            emit("text", { ...base, text: ev.text });
            released += ev.text;
            this.d.store.updateTurn(reply.id, { text: released });
          } else if (ev.type === "citation") {
            citations.push(ev.citation);
            emit("citation", { ...base, ...this.citationView(ev.citation) });
          } else if (ev.type === "label") {
            labels.push(ev.label);
            emit("label", { ...base, ...ev.label });
          } else checks.push(ev.check);
        }
      };
      result = await this.attempt(userId, c, reply, parts, rel, onEvents, active.abort.signal);
      if (lost) {
        if (released) emit("reset", { ...base, reason: "access" });
        released = "";
        citations = [];
        labels = [];
        this.d.store.updateTurn(reply.id, { text: "" });
        result = {
          ...result,
          status: "failed",
          hit: null,
          error: { code: "book-unavailable", message: "This book is no longer on your shelves." },
        };
        checks.push({ kind: "access-lost" });
        break;
      }
      usage.inputTokens += result.usage.inputTokens;
      usage.outputTokens += result.usage.outputTokens;
      model = result.model ?? model;
      if (!result.hit) break;
      const hit = result.hit;
      const last = attempt === 1;
      const kind: CheckEvent["kind"] =
        hit.kind === "reveal"
          ? last
            ? "reveal-pair-withheld"
            : "reveal-pair-regenerated"
          : last
            ? "future-term-withheld"
            : "future-term-regenerated";
      checks.push(
        hit.kind === "term"
          ? { kind, termId: hit.termId }
          : hit.kind === "reveal"
            ? { kind, pairId: hit.pairId }
            : { kind, reason: "quote-beyond" },
      );
      this.d.log.info("screen hit", { turnId: reply.id, kind, ...(hit.kind === "term" ? { termId: hit.termId } : {}) });
      if (released) emit("reset", { ...base, reason: "screen" });
      released = "";
      this.d.store.updateTurn(reply.id, { text: "" });
      if (last) {
        emit("safety", { ...base, kind: "withheld", message: withholdMessage });
        result = { ...result, status: "withheld" };
      }
    }
    // Cut off before any text was released (a reasoning model spent the allowance thinking, or a
    // regeneration ran out after a reset): there is no partial answer to show, so it failed.
    if (result!.status === "truncated" && !released)
      result = {
        ...result!,
        status: "failed",
        error: { code: "no-answer", message: "The model ran out of room before answering; try again." },
      };
    const r = result!;
    const status: TurnStatus = r.status;
    const cost = this.costOf(reply.id);
    finish(status, {
      text: status === "withheld" ? "" : released,
      citations: status === "withheld" ? [] : citations,
      labels: status === "withheld" ? [] : labels,
      checkEvents: checks,
      safetyEvents: checks
        .filter((x) => x.kind.endsWith("withheld") || x.kind.endsWith("regenerated"))
        .map((x: CheckEvent) => ({ kind: x.kind })),
      usage: { ...usage, cost, finishReason: r.finishReason },
      model,
    });
    this.d.traces.finish(traceId, { screening: checks, turnId: reply.id });
    if (r.error) emit("error", { ...base, code: r.error.code, message: r.error.message, retry: status === "failed" });
    if (status === "blocked")
      emit("safety", { ...base, kind: "blocked", message: "The AI provider declined to answer this." });
    emit("voice", { ...base, phase: "end", status, finishReason: r.finishReason, usage });
    emit("done", {
      turns: [
        { id: reader.id, status: "complete" },
        { id: reply.id, status },
      ],
    });
    this.d.onTurn?.({ userId, bookIds: c.scope.bookIds, voiceId: prep.voice.id, conversationId: c.id, cost });
  }

  /**
   * The turn's cost in the instance currency, from the provider layer's call records for the turn
   * (classification, retrieval embeddings, every generation attempt and retry); null when unknown.
   */
  private costOf(turnId: string): number | null {
    const m = this.d.records.costOf(turnId);
    return m === null ? null : m / 1_000_000;
  }

  /** One provider stream through one release. */
  private async attempt(
    userId: string,
    c: Conversation,
    reply: Turn,
    parts: Part[],
    rel: Release,
    onEvents: (e: ReleaseEvent[]) => void,
    signal: AbortSignal,
  ): Promise<AttemptResult> {
    const usage = { inputTokens: 0, outputTokens: 0 };
    let finishReason: string | null = null;
    let model: string | null = null;
    const maxOutputTokens = (() => {
      try {
        return Math.min(recipes.chat.budget.maxOutputTokens, this.d.ai.capabilities("chat").maxOutput);
      } catch {
        return recipes.chat.budget.maxOutputTokens;
      }
    })();
    const ctx = {
      role: "chat" as const,
      purpose: "conversation",
      payerUserId: userId,
      turnId: reply.id,
      bookId: c.scope.bookIds[0]!,
      signal,
    };
    const flush = (status: TurnStatus, error: AttemptResult["error"]): AttemptResult => {
      const end = rel.end();
      onEvents(end.events);
      return { status, hit: end.hit ?? null, finishReason, model, usage, error };
    };
    try {
      for await (const ev of this.d.ai.stream(ctx, { parts, maxOutputTokens })) {
        if (signal.aborted) return flush("stopped", null);
        if (ev.type === "delta") {
          const s = rel.push(ev.text);
          onEvents(s.events);
          if (s.hit) return { status: "failed", hit: s.hit, finishReason, model, usage, error: null };
        } else if (ev.type === "usage") {
          usage.inputTokens += ev.usage.inputTokens;
          usage.outputTokens += ev.usage.outputTokens;
        } else {
          finishReason = ev.finishReason;
          model = ev.model;
        }
      }
      if (signal.aborted) return flush("stopped", null);
      return flush("complete", null);
    } catch (e) {
      if (signal.aborted) return flush("stopped", null);
      if (e instanceof AiError) {
        if (e.code === "Truncated") {
          finishReason = "length";
          return flush("truncated", null);
        }
        if (e.code === "Refused" || e.code === "PolicyBlocked")
          return flush("blocked", { code: "provider-blocked", message: "The AI provider declined to answer." });
        if (e.code === "BudgetExceeded")
          return flush("failed", { code: "budget-exhausted", message: "The AI budget is used up." });
        if (e.code === "NotConfigured")
          return flush("failed", { code: "no-provider", message: "No chat model is set up." });
      }
      return flush("failed", { code: "provider-error", message: "The AI provider failed; try again." });
    }
  }
}
