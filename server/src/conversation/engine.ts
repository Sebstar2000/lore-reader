// SPDX-License-Identifier: AGPL-3.0-only
// The conversation engine (conversation §4, §6): voice listing, the conversation lifecycle and the turn
// pipeline (CONV-26). One engine serves every voice (D15): voices come from the bounded data layer and
// facet declarations, persona instructions from templates, context from the one assembly engine, and
// every word the model writes passes screened release before a reader sees it or it is stored
// (CONV-27, CONV-I1). History, boundary and selection text never come from the client (CONV-I2).
//
// The engine has no genre, book or character branches (CONV-I6). Every voice, the book's (M14) and the
// entities' (M18), joins through `voiceDeclarations`; what an entity may know is its facet's horizon,
// which the bounded layer resolves (BND-22).
import { comparePoints, type Locator, type Point } from "@lore/api";
import type { BoundedData, Voice } from "../boundary/layer.ts";
import { stampOf } from "../boundary/layer.ts";
import { withholdMessage, regenerateInstruction } from "../boundary/screen.ts";

/** Asks the model to go on from a reply that was cut off (CONV-46). */
export const continueInstruction =
  "Your previous answer was cut off. Continue it exactly where it stopped, without repeating anything; keep the same rules.";
import type { Boundary, BoundaryMode, BoundaryService, PositionHint } from "../boundary/service.ts";
import { boundaryModes } from "../boundary/service.ts";
import type { Assembler, Assembly, Rules, UnitFocus, VoiceInput } from "../context/assemble.ts";
import { ContextError } from "../context/assemble.ts";
import { recipes } from "../context/recipes.ts";
import type { TraceStore } from "../context/traces.ts";
import type { Clock } from "../determinism.ts";
import type { Logger } from "../log/logger.ts";
import type { ProviderLayer } from "../ai/layer.ts";
import { AiError, CallCap, capSizes, turnFields, turnScope, type Part, type TurnScope } from "../ai/types.ts";
import type { BudgetView } from "../ai/budget.ts";
import type { CallRecords } from "../ai/records.ts";
import { crisisMatch, crisisMessage } from "./crisis.ts";
import { defaultPeopleSettings, personRule, type PeopleSettings } from "./people.ts";
import { bookVoiceDeclaration, type VoiceDeclaration } from "./voices.ts";
import { composePersona, templateVersion, type Templates } from "./persona.ts";
import { exportJson, exportMarkdown } from "./export.ts";
import {
  ExplainRelease,
  explainGroundingInstruction,
  GroundedRelease,
  groundingInstruction,
  namesUsed,
  ungroundedMessage,
} from "./grounding.ts";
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

/** "Explain this" is for a word, a phrase or about a sentence (CONV-47); more is a passage to ask about. */
export const explainMaxChars = 300;

/** What an explanation asks, in the reader's place: the words are the book's, so the server writes it (CONV-I2). */
export const explainQuestion = (words: string): string =>
  `What is meant by “${words.replace(/\s+/g, " ").trim()}” here?`;

/** The same, as the model is asked it. */
export const explainAsk = "What do the selected words mean here?";

/** A turn scope with the reply id it was made for and the controller that stops it. */
type TurnRun = TurnScope & { turnId: string; abort: AbortController };

/** A cut-off answer as the model is given it: the old numbers mean nothing in a new context. */
const draftText = (text: string): string => text.replace(/\s?\[\d{1,4}\]/g, "");

// ---- errors ------------------------------------------------------------------------------------------

export type ConversationErrorCode =
  | "not-found"
  | "voice-unavailable"
  | "voice-disabled"
  | "no-provider"
  | "budget-exhausted"
  | "rate-limited"
  | "turn-in-progress"
  | "input-too-long"
  | "too-many-participants"
  | "selection-outside-boundary"
  | "selection-outside-horizon"
  | "selection-outside-scope"
  | "selection-invalid"
  | "selection-too-long"
  | "capability-missing"
  | "budget-refused"
  | "draft-outdated"
  | "boundary-unavailable"
  | "not-latest"
  | "conflict"
  | "position-unresolvable"
  | "collapsed";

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

export interface VoiceListing {
  id: string;
  bookId: string;
  displayName: string;
  identityKind: string;
  stances: string[];
  defaultStance: string;
  description: string;
  simulationLabel: string;
  /** Who translated the book, when someone did: an author's words here are the translation's (PHIL-7). */
  translators: string[];
  /** Shown with a real person's voice (S1, S2): the book's portrayal, not the person. */
  realPersonLabel: string | null;
  available: boolean;
  /** Why the voice cannot answer now: `no-provider`, or `not-searchable` until its passages are ready. */
  unavailableReason: string | null;
  /**
   * What the voice still lacks: `lexical-only` until the book is searchable (BND-39), `passages-only` for an
   * author until the book's ideas are extracted.
   */
  degraded: string[];
  /** The stances whose answers may add marked arguments from outside the book now (G3, PD-4). */
  outsideStances: string[];
  /** Whether this reader has seen the voice's simulation note (CONV-34). */
  noticeSeen: boolean;
}

/** The notice that a model may remember a well-known book, as an id beside the voices' own notices. */
export const memoryNoticeId = (bookId: string): string => `memory:${bookId}`;
export const simulationLabel = "AI simulation";
export const realPersonLabel = "As this book portrays them";
/** The same note for an author, whose own text the voice speaks from, in the first person and the third. */
export const authorLabel = "Speaks only from this book";
export const positionLabel = "The book's position, not the author speaking";

/** The note beside a real person's voice (S1, S2), or null. */
function personLabelOf(decl: VoiceDeclaration, v: Voice): string | null {
  if (!decl.policies.realPerson) return null;
  if (v.kind !== "author") return realPersonLabel;
  return decl.phrasing === "third" ? positionLabel : authorLabel;
}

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

/** Why an answer was withheld, from its checks, with the words for it: it went too far, or rested on nothing. */
function withheldAs(checks: readonly CheckEvent[]): { reason: "boundary" | "ungrounded"; message: string } {
  return checks.some((c) => c.kind === "ungrounded-withheld")
    ? { reason: "ungrounded", message: ungroundedMessage }
    : { reason: "boundary", message: withholdMessage };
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
  // "Only up to here" is offered wherever the policy serves more than the point: open books, and units
  // reached out of order under per-unit (PHIL-2, B8).
  if (b.books.some((e) => e.policyApplied !== "progressive") || b.mode === "up-to-here")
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
  /** The stance for this answer (PHIL-8); without one, the conversation's own stance goes on. */
  stance?: string;
  /** The unit asked about (§4.1). */
  unitFocus?: UnitFocus;
  /** Answer from the text alone, whatever the voice and the settings would allow (G3). */
  textOnly?: boolean;
  /** "Explain this" (CONV-47): the question is the selection itself, and `text` is not used. */
  explain?: boolean;
}

/** A unit as it is named to readers. */
export interface UnitName {
  id: string;
  kind: string;
  label: string | null;
  title: string | null;
}

export interface EngineDeps {
  store: ConversationStore;
  boundary: BoundaryService;
  bounded: BoundedData;
  assembler: Assembler;
  ai: ProviderLayer;
  /** Call records, to count and price a turn from every call it made (AI-19). */
  records: Pick<CallRecords, "usageOf">;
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
  /** Whether a model may remember this book (FIC-9); left out, none. */
  wellKnown?: (bookId: string) => boolean;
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
  /** The real-person settings in force for a book (S2, S3; SRV-44). */
  peoplePolicy?: (bookId: string) => PeopleSettings;
  /** Whether the content policy allows an identity, in a stance when named, for a book (S6, SRV-43). */
  voiceAllowed?: (bookId: string, identity: string, stance?: string) => boolean;
  /** Whether outside considerations may be offered in a stance that argues a case (G3, PD-4). */
  outsideInArguments?: () => boolean;
  /** Whether explanations may add labelled general knowledge: what a word meant, what an allusion is to (CONV-47, G3). */
  outsideInExplanations?: () => boolean;
  /** Whether an admin recorded that an author of the book did serious harm (S3). */
  perpetratorAuthor?: (bookId: string) => boolean;
  /** The reader's own "hide chapter titles I have not reached" (WEB-21); null follows the book's policy. */
  hidesUnreachedTitles?: (userId: string) => boolean | null;
  /** Library metadata: who translated the book. */
  translators?: (bookId: string) => string[];
  /** Whether every knowledge facet of the book is ready, so an author has more than passages to go on. */
  knowledgeReady?: (bookId: string) => boolean;
  /** The unit a place is in, and a unit by id in the current version; null when there is none. */
  unitAt?: (bookId: string, version: string, p: Point) => UnitName | null;
  unit?: (bookId: string, unitId: string) => UnitName | null;
  /** Where a unit starts in the current version. */
  unitStart?: (bookId: string, unitId: string) => Point | null;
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
  error: { code: string; message: string } | null;
}

type Prepared = Extract<Awaited<ReturnType<ConversationEngine["prepare"]>>, { crisis: false }>;

export class ConversationEngine {
  private readonly d: EngineDeps;
  private readonly active = new Map<string, ActiveTurn>();
  /** Conversations with a turn being admitted: claimed before any await, so two sends cannot both pass (CONV-11). */
  private readonly claims = new Set<string>();

  constructor(d: EngineDeps) {
    this.d = d;
  }

  /** What a voice offers here, before the admin's switches. */
  private declared(v: Voice): VoiceDeclaration | null {
    return this.d.voiceDeclarations ? this.d.voiceDeclarations(v) : bookVoiceDeclaration(v);
  }

  /**
   * What a voice offers now: read on every listing and every turn, so a change to the content policy holds
   * from the next turn of an open conversation (SRV-46). Null when the voice may not speak here.
   */
  private declarationOf(v: Voice): VoiceDeclaration | null {
    const decl = this.declared(v);
    const allowed = this.d.voiceAllowed;
    if (!decl || !allowed) return decl;
    if (!allowed(v.bookId, decl.identity)) return null;
    const stances = decl.stances.filter((s) => allowed(v.bookId, decl.identity, s));
    if (!stances.length) return null;
    return {
      ...decl,
      stances,
      defaultStance: stances.includes(decl.defaultStance) ? decl.defaultStance : stances[0]!,
    };
  }

  /**
   * The voice and stance for a turn, or a typed refusal: `voice-disabled` when an admin switched the voice
   * or the stance off, `voice-unavailable` when it is not here at all. A stance the reader did not ask for
   * again (the conversation's own, since switched off) falls back to the voice's default.
   */
  private speakerFor(
    voices: readonly Voice[],
    p: Pick<Participant, "voiceId"> & { stance?: string },
    asked: string | undefined,
  ): { voice: Voice; decl: VoiceDeclaration; stance: string } {
    const voice = voices.find((v) => v.id === p.voiceId);
    const offered = voice ? this.declared(voice) : null;
    if (!voice || !offered) throw new ConversationError("voice-unavailable", "that voice is not available here");
    const decl = this.declarationOf(voice);
    if (!decl) throw new ConversationError("voice-disabled", "that voice is switched off");
    if (asked !== undefined && !decl.stances.includes(asked)) {
      if (offered.stances.includes(asked)) throw new ConversationError("voice-disabled", "that stance is switched off");
      throw new ConversationError("voice-unavailable", "that stance is not offered for this voice");
    }
    const stance = asked ?? (p.stance && decl.stances.includes(p.stance) ? p.stance : decl.defaultStance);
    return { voice, decl, stance };
  }

  /** Why a voice cannot answer now, or null. */
  private blocked(v: Voice, decl: VoiceDeclaration): string | null {
    return this.providerReason() ?? (decl.needsSearch && !this.d.searchable(v.bookId) ? "not-searchable" : null);
  }

  private nameOf(v: Voice): string {
    return v.kind === "book" ? this.d.bookTitle(v.bookId) : v.name;
  }

  /** How context assembly is given a voice: its persona plan, and its horizon at this Boundary (B10). */
  private voiceInput(b: Boundary, v: Voice, decl: VoiceDeclaration, stance: string): VoiceInput {
    return {
      id: v.id,
      identity: decl.identity,
      stance,
      persona: decl.persona,
      ...(decl.horizon ? { horizon: this.d.bounded.horizon(b, v.id, decl.horizon) } : {}),
    };
  }

  /** The voice as a turn would hand it to assembly, for the dry run (BND-43); null when it may not speak. */
  voiceAt(b: Boundary, voiceId: string, stance: string): VoiceInput | null {
    const v = this.d.bounded.voices(b).find((x) => x.id === voiceId);
    const decl = v ? this.declarationOf(v) : null;
    return v && decl ? this.voiceInput(b, v, decl, stance) : null;
  }

  /** The ids of voices that may speak at a Boundary, after the real-person rules (CONV-35). */
  speaking(b: Boundary): Set<string> {
    return new Set(
      this.d.bounded
        .voices(b)
        .filter((v) => this.declarationOf(v) !== null)
        .map((v) => v.id),
    );
  }

  /**
   * The stances in which the reader is told that this voice may go outside the book (CONV-41, G3, PD-4): any of
   * them for an explanation, and in a chat those that argue a case.
   */
  private outsideStances(decl: VoiceDeclaration, purpose: Conversation["purpose"] = "chat"): string[] {
    return decl.stances.filter((s) => {
      const o = this.outsideFor(decl, s, purpose);
      return (o.general || o.argument) && (purpose === "explain" || !!decl.outsideStances?.includes(s));
    });
  }

  /**
   * What may come from outside the book in this stance (G3): the one rule the prompt, the release and what the
   * reader is told are all made from. The explanations follow their own switch alone, on or off, whatever the
   * others say. Only the book's voice can go past the text without putting words in anyone's mouth (CONV-41).
   */
  private outsideFor(
    decl: VoiceDeclaration,
    stance: string,
    purpose: Conversation["purpose"],
  ): { general: boolean; argument: boolean } {
    if (decl.identity !== "book") return { general: false, argument: false };
    const explain = purpose === "explain";
    const own = this.d.outsideInExplanations?.() ?? false;
    return {
      general: !!decl.policies.outsideKnowledge && (explain ? own : this.d.outsideKnowledge()),
      argument: !!decl.outsideStances?.includes(stance) && (explain ? own : (this.d.outsideInArguments?.() ?? false)),
    };
  }

  /** Whether the book tells, so far, of a perpetrator: the book voice then speaks as a historian (S3). */
  private historian(voices: readonly Voice[], bookId: string): boolean {
    const settings = this.d.peoplePolicy?.(bookId) ?? defaultPeopleSettings;
    return voices.some((v) => v.bookId === bookId && v.kind === "entity" && personRule(v, settings).perpetrator);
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
  ): { header: Header; voices: VoiceListing[]; memoryNotice: { id: string } | null } {
    const b = this.resolve(userId, { scope: { bookIds }, boundaryMode: mode, unstartedMembers: "signpost" }, hint);
    const seen = this.d.store.noticesSeen(userId);
    const voices: VoiceListing[] = [];
    // The author where there is one, the book, then who the story so far has said most about: a count of
    // in-bounds facts only.
    const weight = new Map<string, number>();
    for (const f of this.d.bounded.facts(b)) for (const x of f.item.entities) weight.set(x, (weight.get(x) ?? 0) + 1);
    const order = (v: Voice): number =>
      v.entityId ? (weight.get(v.entityId) ?? 0) : v.kind === "author" ? Infinity : Number.MAX_VALUE;
    for (const v of this.d.bounded.voices(b).sort((x, y) => (order(x) === order(y) ? 0 : order(y) - order(x)))) {
      const decl = this.declarationOf(v);
      if (!decl) continue;
      const reason = this.blocked(v, decl);
      const degraded = this.d.searchable(v.bookId) ? [] : ["lexical-only"];
      if (v.kind === "author" && this.d.knowledgeReady && !this.d.knowledgeReady(v.bookId))
        degraded.push("passages-only");
      voices.push({
        id: v.id,
        bookId: v.bookId,
        displayName: this.nameOf(v),
        identityKind: decl.identity,
        stances: decl.stances,
        defaultStance: decl.defaultStance,
        description: decl.description,
        simulationLabel,
        translators: v.kind === "author" ? (this.d.translators?.(v.bookId) ?? []) : [],
        realPersonLabel: personLabelOf(decl, v),
        available: reason === null,
        unavailableReason: reason,
        degraded,
        outsideStances: this.outsideStances(decl),
        noticeSeen: seen.has(v.id),
      });
    }
    // Told once per reader and book, before the first conversation about it (FIC-9, D19). Seen through the
    // same route and record as a voice's own notice.
    const known = bookIds.find((x) => this.d.wellKnown?.(x) && !seen.has(memoryNoticeId(x)));
    return { header: headerOf(b), voices, memoryNotice: known ? { id: memoryNoticeId(known) } : null };
  }

  /** The reader has seen the simulation note for this voice (CONV-34: shown the first time they open it). */
  noticeSeen(userId: string, voiceId: string): void {
    this.d.store.noticeSeen(userId, voiceId);
  }

  // ---- lifecycle (CONV-10, CONV-14, CONV-15) --------------------------------------------------------

  create(
    userId: string,
    input: {
      id: string;
      participants: { voiceId: string; stance?: string }[];
      bookIds: string[];
      boundaryMode: BoundaryMode;
      /** The page on screen, as `send` takes it. */
      position?: PositionHint;
      /** The book's explanations (CONV-47): one for each reader and book, so an existing one is returned. */
      purpose?: Conversation["purpose"];
    },
  ): { conversation: Conversation; header: Header } {
    const existing = this.d.store.exists(input.id);
    if (existing) {
      // A retried create returns the same record; another owner's id reads as missing (SYNC-3).
      const mine = existing.owner === userId && !existing.deleted ? this.d.store.get(userId, input.id) : null;
      if (!mine) throw new ConversationError("conflict", "that id is taken");
      const b = this.resolve(userId, mine, input.position);
      return { conversation: this.titledAt(b, mine), header: headerOf(b) };
    }
    const kept = input.purpose === "explain" ? this.d.store.explanations(userId, input.bookIds[0]!) : null;
    if (kept) {
      this.authorize(userId, kept.id);
      const c = this.d.store.inProgress(kept.id) ? kept : this.followAgain(kept);
      return { conversation: c, header: headerOf(this.resolve(userId, c, input.position)) };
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
    // At the page on screen, as the voice list was: someone met on this page may be talked to from it.
    const b = this.resolve(userId, c, input.position);
    const voices = this.d.bounded.voices(b);
    const participants: Participant[] = input.participants.map((p, i) => {
      const { voice: v, decl, stance } = this.speakerFor(voices, p, p.stance);
      return {
        id: `p${i + 1}`,
        voiceId: v.id,
        identity: { kind: decl.identity, ref: v.entityId ?? v.bookId },
        stance,
        ...(v.kind === "author" ? { name: v.name } : {}),
      };
    });
    const conversation = this.d.store.create(userId, {
      id: input.id,
      kind: "single",
      purpose: input.purpose ?? "chat",
      participants,
      ...c,
    });
    return { conversation, header: headerOf(b) };
  }

  /**
   * Every explanation starts from where the reader is. "Whole book" chosen for an earlier one was for that one:
   * the next is a single press on the page, with nothing said first about going further (B8).
   */
  private followAgain(c: Conversation): Conversation {
    if (c.boundaryMode === "follow") return c;
    this.d.store.setBoundaryMode(c.id, "follow");
    return { ...c, boundaryMode: "follow", revision: c.revision + 1 };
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
    // A book the reader can no longer open answers as missing; their record stays in export (LIB-39).
    const { c } = this.authorize(userId, id);
    const b = this.resolve(userId, c, opts.position);
    const turns = this.d.store.turns(c.id);
    const view = turns.map((t) => {
      const collapsed = !this.d.bounded.containsStamp(b, t.boundaryAt);
      return this.turnView(userId, b, t, collapsed && !opts.includeLater, collapsed);
    });
    const hidden = view.filter((t) => t.collapsed).length;
    const banners: { kind: string; label: string; hidden?: number }[] = [];
    if (hidden > 0) banners.push({ kind: "gone-back", label: b.books[0]?.label ?? "", hidden });
    const last = turns.filter((t) => this.d.bounded.containsStamp(b, t.boundaryAt)).at(-1);
    if (last && this.movedOn(b, last)) banners.push({ kind: "read-on", label: b.books[0]?.label ?? "" });
    return {
      conversation: this.titledAt(b, c),
      header: headerOf(b),
      voices: this.participantsAt(b, c),
      turns: view,
      banners,
      active: this.d.store.inProgress(c.id)?.id ?? null,
    };
  }

  /**
   * Who each participant is at this Boundary: its name as the reader knows it now, or null when the voice
   * is not here now (the reader went back, the rules changed, or the book's knowledge was replaced). An
   * author keeps the name their part of the conversation was held under, for the record.
   */
  private participantsAt(b: Boundary, c: Conversation) {
    const voices = this.d.bounded.voices(b);
    return c.participants.map((p) => {
      const v = voices.find((x) => x.id === p.voiceId);
      const decl = v ? this.declarationOf(v) : null;
      return {
        participantId: p.id,
        voiceId: p.voiceId,
        displayName: v && decl ? this.nameOf(v) : null,
        recordedName: p.name ?? null,
        outsideStances: decl ? this.outsideStances(decl, c.purpose) : [],
        stance: decl && !decl.stances.includes(p.stance) ? decl.defaultStance : p.stance,
        stances: decl?.stances ?? [],
        translators: v?.kind === "author" && decl ? (this.d.translators?.(v.bookId) ?? []) : [],
        realPersonLabel: v && decl ? personLabelOf(decl, v) : null,
      };
    });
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

  /**
   * A unit as this reader may see it named here. Unit titles are public, as a table of contents is, unless
   * the reader hides the titles they have not reached (WEB-21): then its kind and number.
   */
  private unitNamed(userId: string, b: Boundary, f: UnitFocus): UnitName | null {
    const u = this.d.unit?.(f.bookId, f.unitId) ?? null;
    const e = b.books.find((x) => x.bookId === f.bookId);
    if (!u?.title) return u;
    const hides = this.d.hidesUnreachedTitles?.(userId) ?? e?.policyApplied !== "open";
    const start = this.d.unitStart?.(f.bookId, f.unitId);
    const reached = !!e && !!start && this.d.bounded.containsRange(b, f.bookId, { start, end: start });
    return hides && !reached ? { ...u, title: null } : u;
  }

  private turnView(userId: string, b: Boundary, t: Turn, hideText: boolean, collapsed: boolean) {
    return {
      id: t.id,
      author: t.author,
      participantId: t.participantId,
      replyTo: t.replyTo,
      variantIndex: t.variantIndex,
      selected: t.selected,
      status: t.status,
      stance: t.stance,
      explain: t.explain,
      unitFocus:
        hideText || !t.unitFocus
          ? null
          : {
              bookId: t.unitFocus.bookId,
              only: t.unitFocus.only === true,
              unit: this.unitNamed(userId, b, t.unitFocus),
            },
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
      withheldReason: t.status === "withheld" ? withheldAs(t.checkEvents).reason : null,
      createdAt: t.createdAt,
    };
  }

  /** The unit a cited passage is in ("Book 4, 3"), so a citation can say where it is (§4.1). */
  private unitOf(c: TurnCitation): UnitName | null {
    return c.orphaned ? null : (this.d.unitAt?.(c.bookId, c.contentVersion, c.start) ?? null);
  }

  citationView(c: TurnCitation) {
    return {
      handle: c.handle,
      bookId: c.bookId,
      range: c.orphaned ? null : this.locatorRange(c.bookId, c.contentVersion, c.start, c.end),
      unit: this.unitOf(c),
      labels: c.labels,
      text: c.text,
      orphaned: c.orphaned === true,
    };
  }

  /** Conversations with B5-safe previews (CONV-15), newest activity first. */
  list(
    userId: string,
    f: { bookId?: string; voiceId?: string; limit?: number; before?: { at: string; id: string } },
    position?: PositionHint,
  ) {
    return this.d.store.list(userId, f).map((c) => {
      // The page on screen counts as it does in the transcript, so a question just asked about it is not
      // shown as "later" before the reading position has synced (CONV-17).
      const hint = position && c.scope.bookIds.includes(position.bookId) ? position : undefined;
      const preview = this.preview(userId, c, hint);
      return { conversation: this.titled(userId, c, hint), preview };
    });
  }

  /**
   * A title made from the first question shows only while that question is inside the boundary: it can
   * name something from later in the book (B5). A title the reader typed is theirs and always shows.
   */
  private titled(userId: string, c: Conversation, hint?: PositionHint): Conversation {
    if (c.titleCustom || !c.title) return c;
    let b: Boundary;
    try {
      b = this.resolve(userId, c, hint);
    } catch {
      return { ...c, title: "" };
    }
    return this.titledAt(b, c);
  }

  /** The same, at the Boundary the rest of the answer was resolved at: one place for all of it. */
  private titledAt(b: Boundary, c: Conversation): Conversation {
    if (c.titleCustom || !c.title) return c;
    const first = this.d.store.turns(c.id).find((t) => t.author === "reader");
    return !first || this.d.bounded.containsStamp(b, first.boundaryAt) ? c : { ...c, title: "" };
  }

  /** Rename, or change the boundary mode (CONV-33), against the expected revision. */
  update(
    userId: string,
    id: string,
    expectedRevision: number,
    patch: { title?: string; boundaryMode?: BoundaryMode },
    position?: PositionHint,
  ) {
    this.get(userId, id);
    if (patch.boundaryMode !== undefined && !boundaryModes.includes(patch.boundaryMode))
      throw new ConversationError("conflict", "unknown boundary mode");
    // A page that cannot be placed is refused before anything changes.
    if (position) this.resolve(userId, this.get(userId, id), position);
    const c = this.d.store.update(userId, id, expectedRevision, patch);
    if (!c)
      throw new ConversationError("conflict", "the conversation changed; reload it", {
        current: this.titled(userId, this.get(userId, id), position),
      });
    const b = this.resolve(userId, c, position);
    return { conversation: this.titledAt(b, c), header: headerOf(b) };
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

  /**
   * One conversation as Markdown or JSON (§7 export, P4). The reader's own record: their words and the
   * replies they were given, collapsed turns included and marked, kept after the book is deleted
   * (LIB-39). Export is not a way to read the book: a cited passage's text is left out for a book the
   * reader can no longer open, and the reader's own selections stay as their quote selectors.
   */
  exportOne(userId: string, id: string, format: "markdown" | "json"): string {
    const c = this.get(userId, id);
    let b: Boundary | null = null;
    try {
      b = this.resolve(userId, c);
    } catch {
      b = null;
    }
    const open = new Map(c.scope.bookIds.map((x) => [x, this.d.canAccess(userId, x)]));
    const turns = this.d.store.turns(c.id).map((stored) => {
      const turn = {
        ...stored,
        citations: stored.citations.map((ct) => (open.get(ct.bookId) ? ct : { ...ct, text: "", orphaned: true })),
      };
      const links: Record<number, string> = {};
      for (const ct of turn.citations) {
        const r = ct.orphaned ? null : this.locatorRange(ct.bookId, ct.contentVersion, ct.start, ct.end);
        // The content version is in the link, so a later edition can tell the passage moved (WEB-29).
        if (r)
          links[ct.handle] =
            `/read/${ct.bookId}?range=${rangeParam(r)}&version=${encodeURIComponent(ct.contentVersion)}`;
      }
      const units: Record<number, UnitName> = {};
      for (const ct of turn.citations) {
        const u = this.unitOf(ct);
        if (u) units[ct.handle] = u;
      }
      return { turn, units, collapsed: !b || !this.d.bounded.containsStamp(b, turn.boundaryAt), links };
    });
    // An entity goes by its name as the reader knows it now (FIC-1), and by its kind when it has none here.
    const now = b ? this.participantsAt(b, c) : [];
    const voiceNames = Object.fromEntries(
      c.participants.map((p) => {
        if (p.identity.kind === "book")
          return [p.id, open.get(p.identity.ref) ? this.d.bookTitle(p.identity.ref) : p.voiceId];
        const known = c.scope.bookIds.every((x) => open.get(x));
        const name = known && now.find((x) => x.participantId === p.id)?.displayName;
        return [p.id, name || p.name || `A ${p.identity.kind}`];
      }),
    );
    const x = { conversation: c, voiceNames, turns, simulationLabel, exportedAt: this.d.clock.now().toISOString() };
    return format === "json" ? JSON.stringify(exportJson(x), null, 2) : exportMarkdown(x);
  }

  /** The B5-safe preview line for the list (CONV-15). */
  preview(userId: string, c: Conversation, hint?: PositionHint): { text: string | null; later: boolean } {
    const last = this.d.store
      .turns(c.id)
      .filter((t) => t.selected)
      .at(-1);
    if (!last) return { text: null, later: false };
    let b: Boundary;
    try {
      b = this.resolve(userId, c, hint);
    } catch {
      return { text: null, later: true };
    }
    if (!this.d.bounded.containsStamp(b, last.boundaryAt)) return { text: null, later: true };
    return { text: last.text.slice(0, 140), later: false };
  }

  // ---- the turn pipeline (CONV-26) --------------------------------------------------------------------

  /**
   * Admits one turn into a conversation (CONV-11, CONV-43): claims the conversation and takes a rate-limit
   * slot before anything asynchronous, so overlapping sends cannot both pass. The database's one-streaming
   * index backs the claim. `release` drops the claim once the reply is stored (or the turn is refused);
   * `refund` gives the slot back when the turn never starts, unless it already made model calls: those cost.
   */
  private admit(userId: string, conversationId: string): { release: () => void; refund: () => void } {
    if (this.claims.has(conversationId) || this.d.store.inProgress(conversationId))
      throw new ConversationError("turn-in-progress", "a reply is still being written");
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
    const hitId = this.d.store.hit(userId);
    this.claims.add(conversationId);
    return {
      release: () => this.claims.delete(conversationId),
      refund: () => this.d.store.unhit(hitId),
    };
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

  private selectionOf(b: Boundary, s: SendInput["selection"], max = Infinity): Selection | null {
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
    if (r.text.length > max)
      throw new ConversationError("selection-too-long", "that is too long to explain; ask about it instead", { max });
    return { bookId: s.bookId, contentVersion: r.contentVersion, start, end, exact: r.text.slice(0, 2000) };
  }

  /** A unit in words: its title in quotes, or its kind and label ("entry 4"), or just its kind. */
  private unitName(f: UnitFocus): string {
    const u = this.d.unit?.(f.bookId, f.unitId);
    if (u?.title) return `"${u.title}"`;
    return [u?.kind ?? "part", u?.label].filter(Boolean).join(" ");
  }

  /** The unit asked about, when the book still has it; null for none, or for a preference that is gone. */
  private focusOf(b: Boundary, f: UnitFocus | undefined, regenerate: boolean): UnitFocus | null {
    if (!f) return null;
    if (b.books.some((e) => e.bookId === f.bookId) && this.d.unit?.(f.bookId, f.unitId))
      return { bookId: f.bookId, unitId: f.unitId, ...(f.only ? { only: true } : {}) };
    // A new edition can have other units. A preference is let go when an old question is asked again; a
    // scope is not, because the answer would draw on more than the reader allowed.
    if (regenerate && !f.only) return null;
    throw new ConversationError("selection-invalid", "that part of the book could not be found");
  }

  /**
   * Steps 1 to 9 of the pipeline: everything that can fail before a model call, as a typed error with no
   * turn stored. History is read before the new turn is stored, so it holds only earlier turns.
   */
  private async prepare(
    userId: string,
    c: Conversation,
    input: SendInput,
    opts: { regenerate?: boolean; turn: TurnScope; contained?: Turn[]; askedIn?: string; draft?: Turn },
  ) {
    // 2. Input cap and budget pre-check (CONV-44, CONV-45, RL3); one turn at a time and the rate limit
    // were claimed by `admit` before this.
    if (!opts.regenerate && !input.explain && (input.text.length > this.d.limits.maxInputChars || !input.text.trim()))
      throw new ConversationError("input-too-long", "that message is empty or too long", {
        max: this.d.limits.maxInputChars,
      });
    // 3. The input safety screen comes before any model call (S4).
    // The words of an explanation are the book's, not something the reader says of themselves.
    const crisis = !input.explain && crisisMatch(input.text);
    // 4. The boundary per book in scope (B1, B2, B7, B12).
    const b = this.resolve(userId, c, input.position);
    // A regeneration or continuation re-sends earlier turns: each must be inside the boundary now (B5).
    if (opts.contained?.some((t) => !this.d.bounded.containsStamp(b, t.boundaryAt)))
      throw new ConversationError("collapsed", "that exchange is from later in the book than where you are now");
    // 5. Availability and policy for the replying participant (B9).
    const p = c.participants[0]!;
    // A crisis reply is not the voice's and draws on nothing the reader picked, so no switched-off voice,
    // stance or missing passage may stand in its way (CONV-37).
    if (crisis)
      return {
        crisis: true as const,
        b,
        p,
        text: input.text,
        stance: p.stance,
        selection: null,
        unitFocus: null,
        position: input.position,
      };
    const voices = this.d.bounded.voices(b);
    const { voice, decl, stance } = this.speakerFor(voices, p, input.explain ? "tutor" : input.stance);
    // 6. The selection, re-resolved from canonical text (CONV-17, CONV-18), and the unit asked about.
    const selection = this.selectionOf(b, input.selection, input.explain ? explainMaxChars : Infinity);
    // A word, a phrase or a sentence stands in one paragraph; more than that is a passage to ask about.
    if (input.explain && selection && selection.start.seq !== selection.end.seq)
      throw new ConversationError("selection-too-long", "only words in one paragraph can be explained", {
        max: explainMaxChars,
      });
    // Asked again too: without its words, which a new edition can lose, there is nothing left to explain.
    if (input.explain && !selection)
      throw new ConversationError("selection-invalid", "there is nothing selected to explain");
    const text = input.explain && selection ? explainQuestion(selection.exact) : input.text;
    const unitFocus = this.focusOf(b, input.unitFocus, opts.regenerate === true);
    if (decl.needsSearch && !this.d.searchable(voice.bookId))
      throw new ConversationError("capability-missing", "that voice needs the book to be searchable");
    const userMaxInputTokens = this.budgetCheck();
    // 7 to 9. Persona instructions, then history and context through the one assembly engine (B3, B5, B10).
    const title = this.d.bookTitle(voice.bookId);
    const outside = this.outsideFor(decl, stance, c.purpose);
    const outsideAllowed = !input.textOnly && outside.general;
    const outsideInCase = !input.textOnly && outside.argument;
    const keepOutside = outsideAllowed || outsideInCase;
    const translators = voice.kind === "author" ? (this.d.translators?.(voice.bookId) ?? []) : [];
    const rules: Rules = composePersona(this.d.templates, {
      identity: decl.identity,
      voiceName:
        voice.kind === "book" || decl.phrasing === "third"
          ? `the book itself, ${title}`
          : voice.kind === "author"
            ? `${voice.name}, the author of ${title}`
            : `${voice.name}, from ${title}`,
      title,
      stance,
      ...(input.explain ? { explain: true } : {}),
      // A section title can say what this voice was not there for ("The Boathouse"), so a voice with a
      // horizon is told only that there is more (BND-22).
      progress: decl.horizon && progressOf(b) !== null ? "only part of the book" : progressOf(b),
      ...(decl.phrasing ? { phrasing: decl.phrasing } : {}),
      ...(translators.length ? { translator: translators.join(" and ") } : {}),
      policies: {
        ...decl.policies,
        historian: decl.identity === "book" && this.historian(voices, voice.bookId),
        historianOfAuthor: decl.identity === "book" && (this.d.perpetratorAuthor?.(voice.bookId) ?? false),
        outsideKnowledge: outsideAllowed,
        outsideArguments: outsideInCase,
      },
    });
    let assembly: Assembly;
    try {
      assembly = await this.d.assembler.assemble({
        voice: this.voiceInput(b, voice, decl, stance),
        rules,
        boundary: b,
        // The book's own words stay among the book's material, marked: only the reader's go in as the question.
        question: input.explain ? explainAsk : text,
        ...(selection ? { selection: { bookId: selection.bookId, start: selection.start, end: selection.end } } : {}),
        ...(unitFocus ? { unitFocus, unitName: this.unitName(unitFocus) } : {}),
        outside: keepOutside,
        conversationId: c.id,
        ...(opts.askedIn ? { askedIn: opts.askedIn } : {}),
        ...(opts.draft ? { draft: { text: draftText(opts.draft.text), evidence: opts.draft.evidence } } : {}),
        recipe: selection ? (input.explain ? recipes.explain : recipes.passage) : recipes.chat,
        ...(userMaxInputTokens !== undefined ? { userMaxInputTokens } : {}),
        turn: opts.turn,
      });
    } catch (e) {
      if (e instanceof ContextError) throw new ConversationError(e.code, e.message);
      throw e;
    }
    // Outside-knowledge blocks are never spoken by a character, person or author identity (CONV-41).
    return {
      crisis: false as const,
      b,
      p,
      text,
      voice,
      stance,
      selection,
      unitFocus,
      assembly,
      version: templateVersion(rules),
      keepOutside,
      identity: decl.identity,
      position: input.position,
      turnScope: opts.turn,
    };
  }

  /**
   * The one authorization for a turn operation (send, regenerate, continue, resume, retry, stop): the
   * conversation is the user's, every book in scope is still theirs to open (P2, BND-7), and the turn,
   * when named, belongs to the conversation. Another user's ids read as missing (P1).
   */
  private authorize(userId: string, conversationId: string, turnId?: string): { c: Conversation; t: Turn | null } {
    const c = this.get(userId, conversationId);
    if (!c.scope.bookIds.every((id) => this.d.canAccess(userId, id)))
      throw new ConversationError("not-found", "no such conversation");
    if (turnId === undefined) return { c, t: null };
    const t = this.d.store.turn(turnId);
    if (!t || t.conversationId !== c.id) throw new ConversationError("not-found", "no such turn");
    return { c, t };
  }

  /**
   * Sends a reader turn (CONV-11) and streams the reply. Runs steps 1 to 9 before anything is stored;
   * their failures throw ConversationError. Then the reader turn and the reply turn are stored together
   * (the reply before its first text) and the reply streams through screened release. The generation
   * goes on if the client disconnects (CONV-16); listeners receive events as they are released.
   */
  async send(
    userId: string,
    conversationId: string,
    input: SendInput,
  ): Promise<{ turnId: string; events: AsyncIterable<TurnEvent> }> {
    const { c: found } = this.authorize(userId, conversationId);
    const again = this.d.store.byClientId(found.id, input.clientTurnId);
    if (again) {
      // An idempotent retry: the reply's stream again, under the same checks as resuming it (CONV-11).
      const reply = this.d.store.turns(found.id).find((t) => t.replyTo === again.id && t.selected);
      if (!reply) throw new ConversationError("conflict", "that turn was already sent");
      return { turnId: reply.id, events: this.openTurn(userId, found.id, reply.id, 0, input.position) };
    }
    if (input.explain && found.purpose !== "explain")
      throw new ConversationError("conflict", "explanations have a conversation of their own");
    const slot = this.admit(userId, found.id);
    const turn = this.turnOf(userId);
    try {
      // Only once nothing else is being written there: a change of boundary takes an answer in progress back.
      const c = input.explain ? this.followAgain(found) : found;
      const prep = await this.prepare(userId, c, input, { turn });
      return this.d.store.atomically(() => {
        const reader = this.d.store.addTurn(c.id, {
          author: "reader",
          clientTurnId: input.clientTurnId,
          text: prep.text,
          selection: prep.selection,
          stance: prep.stance,
          unitFocus: prep.unitFocus,
          textOnly: input.textOnly === true,
          explain: input.explain === true,
          boundaryAt: stampOf(prep.b),
          boundaryMode: c.boundaryMode,
          status: "complete",
          boundaryLabels: labelsOf(prep.b),
        });
        if (prep.crisis) return this.crisisReply(c, reader, prep.b, 0);
        if (prep.stance !== prep.p.stance) this.d.store.setStance(c.id, prep.p.id, prep.stance);
        return this.startReply(userId, c, reader, prep, { variant: 0 }, turn);
      });
    } catch (e) {
      if (!turn.caps?.some((x) => x.used > 0)) slot.refund();
      throw e;
    } finally {
      slot.release();
    }
  }

  /** Regenerates the latest voice reply as a new variant, with a fresh boundary (CONV-13). */
  regenerate(
    userId: string,
    conversationId: string,
    replyTurnId: string,
    position?: PositionHint,
  ): Promise<{ turnId: string; events: AsyncIterable<TurnEvent> }> {
    return this.again(userId, conversationId, replyTurnId, position, "regenerate");
  }

  /** Continues a reply that was cut off (CONV-46): the same reply grows from where it stopped. */
  continue(
    userId: string,
    conversationId: string,
    replyTurnId: string,
    position?: PositionHint,
  ): Promise<{ turnId: string; events: AsyncIterable<TurnEvent> }> {
    return this.again(userId, conversationId, replyTurnId, position, "continue");
  }

  private async again(
    userId: string,
    conversationId: string,
    replyTurnId: string,
    position: PositionHint | undefined,
    how: "regenerate" | "continue",
  ): Promise<{ turnId: string; events: AsyncIterable<TurnEvent> }> {
    const { c } = this.authorize(userId, conversationId);
    const ex = this.d.store.latestExchange(c.id);
    const target = ex?.replies.find((r) => r.id === replyTurnId);
    if (!ex || !target || target.author !== "voice")
      throw new ConversationError("not-latest", "only the latest reply can be regenerated");
    if (how === "continue" && (target.status !== "truncated" || !target.text))
      throw new ConversationError("not-latest", "only an answer that was cut off can be continued");
    const input: SendInput = {
      clientTurnId: "",
      text: ex.reader.text,
      // The stance and the unit are the question's own, so asking again asks the same thing (CONV-13).
      ...(ex.reader.stance ? { stance: ex.reader.stance } : {}),
      ...(ex.reader.unitFocus ? { unitFocus: ex.reader.unitFocus } : {}),
      ...(ex.reader.textOnly ? { textOnly: true } : {}),
      ...(ex.reader.explain ? { explain: true } : {}),
      ...(position ? { position } : {}),
      ...(ex.reader.selection && !ex.reader.selection.orphaned
        ? (() => {
            const s = ex.reader.selection;
            const start = this.d.toLocator(s.bookId, s.start, s.contentVersion);
            const end = this.d.toLocator(s.bookId, s.end, s.contentVersion);
            return start && end ? { selection: { bookId: s.bookId, start, end } } : {};
          })()
        : {}),
    };
    const slot = this.admit(userId, c.id);
    const turn = this.turnOf(userId, how === "continue" ? target.id : undefined);
    try {
      // The reader turn and the reply are re-sent to the model: both must be inside the boundary now (B5).
      const prep = await this.prepare(userId, c, input, {
        regenerate: true,
        turn,
        contained: [ex.reader, target],
        askedIn: ex.reader.id,
        ...(how === "continue" ? { draft: target } : {}),
      });
      return this.d.store.atomically(() => {
        const variant = Math.max(...ex.replies.map((r) => r.variantIndex)) + 1;
        if (prep.crisis) return this.crisisReply(c, ex.reader, prep.b, variant);
        if (how === "continue") return this.startReply(userId, c, ex.reader, prep, { continueOf: target }, turn);
        return this.startReply(userId, c, ex.reader, prep, { variant }, turn);
      });
    } catch (e) {
      if (!turn.caps?.some((x) => x.used > 0)) slot.refund();
      throw e;
    } finally {
      slot.release();
    }
  }

  /**
   * One turn as one unit of accounting (AI-19, AI-20): the reply's id is allocated before context assembly,
   * so question classification, retrieval, generation, retries and regeneration carry the same payer, turn
   * id, call cap and cancel signal.
   */
  private turnOf(userId: string, turnId: string = this.d.store.newId()): TurnRun {
    const abort = new AbortController();
    const caps = [new CallCap("turn", capSizes.turn)];
    return { ...turnScope({ payerUserId: userId, turnId, caps, signal: abort.signal }), turnId, abort };
  }

  /** Stops a reply: cancels the provider stream and keeps the released text (CONV-12). */
  stop(userId: string, conversationId: string, turnId: string): boolean {
    const c = this.get(userId, conversationId);
    const t = this.d.store.turn(turnId);
    if (!t || t.conversationId !== c.id) return false;
    const a = this.active.get(t.id);
    if (!a) return false;
    a.abort.abort();
    return true;
  }

  /** Waits for a turn's generation to end (tests and shutdown). */
  async settled(turnId: string): Promise<void> {
    await this.active.get(turnId)?.done;
  }

  /**
   * A reply's stream for a client that reconnects or retries (CONV-16), under the same checks as asking:
   * the user still has the book, and the reply was made inside where they are now (B5). Checked before
   * the stream opens. A reply still being written streams its released events after `after`, then live
   * ones; a finished reply is replayed from what was stored, so retention and re-import cannot leave it
   * empty or stale.
   */
  openTurn(
    userId: string,
    conversationId: string,
    turnId: string,
    after: number,
    position?: PositionHint,
  ): AsyncIterable<TurnEvent> {
    const { c, t } = this.authorize(userId, conversationId, turnId);
    if (!t || t.author === "reader") throw new ConversationError("not-found", "no such turn");
    const b = this.resolve(userId, c, position);
    if (!this.d.bounded.containsStamp(b, t.boundaryAt))
      throw new ConversationError("collapsed", "that answer is from later in the book than where you are now");
    if (this.active.has(t.id)) return this.live(t.id, after);
    return this.replay(t, b, after);
  }

  /** A finished reply as stream events, from the stored turn; a resumed client is told to start over. */
  private async *replay(t: Turn, b: Boundary, after: number): AsyncGenerator<TurnEvent> {
    const base = { participantId: t.participantId, turnId: t.id };
    const out: [TurnEvent["event"], Record<string, unknown>][] = [];
    if (after > 0) out.push(["reset", { ...base, reason: "replay" }]);
    out.push(["boundary", { header: headerOf(b), readerTurnId: t.replyTo }]);
    if (t.author === "lore") {
      const resources = this.d.crisisResources();
      out.push(["safety", { kind: "crisis", turnId: t.id, message: t.text, resources, from: "lore" }]);
    } else {
      out.push(["voice", { ...base, phase: "start", simulationLabel, stance: t.stance }]);
      if (t.status === "withheld") out.push(["safety", { ...base, kind: "withheld", ...withheldAs(t.checkEvents) }]);
      else {
        for (const ct of t.citations) out.push(["citation", { ...base, ...this.citationView(ct) }]);
        if (t.text) out.push(["text", { ...base, text: t.text }]);
        for (const l of t.labels) out.push(["label", { ...base, ...l }]);
      }
      if (t.status === "blocked")
        out.push(["safety", { ...base, kind: "blocked", message: "The AI provider declined to answer this." }]);
      const usage = t.usage ? { inputTokens: t.usage.inputTokens, outputTokens: t.usage.outputTokens } : null;
      out.push([
        "voice",
        { ...base, phase: "end", status: t.status, finishReason: t.usage?.finishReason ?? null, usage },
      ]);
    }
    out.push([
      "done",
      {
        turns: [
          { id: t.replyTo, status: "complete" },
          { id: t.id, status: t.status },
        ],
      },
    ]);
    let id = after;
    for (const [event, data] of out) yield { id: ++id, event, data };
  }

  /** Every released event after `after`, then live ones until the turn ends (CONV-16). */
  private async *live(turnId: string, after: number): AsyncGenerator<TurnEvent> {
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
        if (e.event === "done") return;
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
    c: Conversation,
    reader: Turn,
    b: Boundary,
    variant: number,
  ): { turnId: string; events: AsyncIterable<TurnEvent> } {
    const msg = crisisMessage(this.d.crisisResources());
    const t = this.d.store.addTurn(c.id, {
      author: "lore",
      replyTo: reader.id,
      variantIndex: variant,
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
    return { turnId: t.id, events: this.replay(this.d.store.turn(t.id)!, b, 0) };
  }

  private startReply(
    userId: string,
    c: Conversation,
    reader: Turn,
    prep: Prepared,
    as: { variant: number } | { continueOf: Turn },
    turn: TurnRun,
  ): { turnId: string; events: AsyncIterable<TurnEvent> } {
    let reply: Turn;
    let after = 0;
    if ("continueOf" in as) {
      // The same reply grows from a context assembled here and now, so it takes this place's stamp before
      // any more of it is released: kept under its first one, what is added would still show, and be sent
      // to a model again, once the reader went back (B5, D19). The new stamp contains the old (`contained`).
      after = this.d.store.lastEventSeq(as.continueOf.id);
      this.d.store.updateTurn(as.continueOf.id, {
        status: "streaming",
        completedAt: null,
        boundaryAt: stampOf(prep.b),
        boundaryMode: c.boundaryMode,
        boundaryLabels: labelsOf(prep.b),
      });
      reply = this.d.store.turn(as.continueOf.id)!;
    } else
      reply = this.d.store.addTurn(c.id, {
        id: turn.turnId,
        author: "voice",
        participantId: prep.p.id,
        replyTo: reader.id,
        variantIndex: as.variant,
        boundaryAt: stampOf(prep.b),
        boundaryMode: c.boundaryMode,
        status: "streaming",
        stance: prep.stance,
        templateVersion: prep.version,
        boundaryLabels: labelsOf(prep.b),
      });
    const active: ActiveTurn = { abort: turn.abort, listeners: new Set(), done: Promise.resolve() };
    this.active.set(reply.id, active);
    const prior = "continueOf" in as ? as.continueOf : null;
    active.done = this.generate(userId, c, reader, reply, prep, active, prior, after)
      .catch((e: unknown) => {
        // Whatever went wrong, the turn ends failed rather than blocking the conversation (CONV-46).
        this.d.log.error("turn failed", { turnId: reply.id, error: (e as Error).message });
        if (this.d.store.turn(reply.id)?.status === "streaming")
          this.d.store.updateTurn(reply.id, { status: "failed", completedAt: this.d.clock.now().toISOString() });
        let seq = this.d.store.lastEventSeq(reply.id);
        const end = (event: TurnEvent["event"], data: Record<string, unknown>): void => {
          seq++;
          this.d.store.appendEvent(reply.id, seq, event, data);
          for (const l of active.listeners) l({ id: seq, event, data });
        };
        end("error", {
          turnId: reply.id,
          code: "provider-error",
          message: "The answer failed; try again.",
          retry: true,
        });
        end("done", {
          turns: [
            { id: reader.id, status: "complete" },
            { id: reply.id, status: "failed" },
          ],
        });
      })
      .catch((e: unknown) => {
        this.d.log.error("a failed turn could not be recorded", { turnId: reply.id, error: (e as Error).message });
      })
      .finally(() => {
        this.active.delete(reply.id);
        for (const l of active.listeners) l({ id: Number.MAX_SAFE_INTEGER, event: "done", data: {} });
      });
    return { turnId: reply.id, events: this.live(reply.id, after) };
  }

  /**
   * Whether an answer may go on being released: the reader still has every book in scope (BND-7), and the
   * boundary now still contains the one the answer was made under. Starting again, going back, a narrower
   * mode or override, a policy change or a new content version all end it (B1, B5, B11).
   */
  private stillInBounds(userId: string, c: Conversation, prep: Prepared): "access" | "boundary" | null {
    if (!c.scope.bookIds.every((id) => this.d.canAccess(userId, id))) return "access";
    const now = this.d.store.get(userId, c.id);
    if (!now) return "access";
    try {
      const b = this.resolve(userId, now, prep.position);
      return this.d.bounded.containsStamp(b, stampOf(prep.b)) ? null : "boundary";
    } catch {
      return "boundary";
    }
  }

  /** Whether a character may still have what was put together for it: its knowledge can change meanwhile (B10). */
  private stillKnown(userId: string, c: Conversation, prep: Prepared): boolean {
    if (!prep.assembly.evidence) return true;
    const b = this.resolve(userId, this.d.store.get(userId, c.id) ?? c, prep.position);
    const voice = this.voiceAt(b, prep.voice.id, prep.stance);
    return !!voice && this.d.assembler.stillHolds(b, voice, prep.assembly);
  }

  /** Steps 8 to 12 for one reply; `prior` is the cut-off reply a continuation grows (CONV-46). */
  private async generate(
    userId: string,
    c: Conversation,
    reader: Turn,
    reply: Turn,
    prep: Prepared,
    active: ActiveTurn,
    prior: Turn | null,
    after: number,
  ): Promise<void> {
    let seq = after;
    const emit = (event: TurnEvent["event"], data: Record<string, unknown>): void => {
      seq++;
      this.d.store.appendEvent(reply.id, seq, event, data);
      const e = { id: seq, event, data };
      for (const l of active.listeners) l(e);
    };
    const base = { participantId: prep.p.id, turnId: reply.id };
    emit("boundary", { header: headerOf(prep.b), readerTurnId: reader.id });
    emit("voice", { ...base, phase: "start", simulationLabel, stance: prep.stance });

    const finish = (status: TurnStatus, patch: Parameters<ConversationStore["updateTurn"]>[1] = {}): void => {
      this.d.store.updateTurn(reply.id, { status, completedAt: this.d.clock.now().toISOString(), ...patch });
    };

    const assembly = prep.assembly;
    const traceId = this.d.traces.save(userId, assembly, { turnId: reply.id });
    this.d.store.updateTurn(reply.id, {
      contextTraceId: traceId,
      ...(assembly.evidence ? { evidence: assembly.evidence } : {}),
    });

    // What the reply already holds: nothing, or the cut-off text a continuation goes on from.
    const start = {
      text: prior?.text ?? "",
      citations: prior?.citations ?? [],
      labels: prior?.labels ?? [],
    };
    const lastHandle = Math.max(0, ...start.citations.map((x) => x.handle));
    // Back to the start state after a retraction: the client is told to reset, then shown the prior text again.
    const retract = (reason: string): void => {
      emit("reset", { ...base, reason });
      this.d.store.updateTurn(reply.id, { text: start.text });
      if (!prior) return;
      for (const ct of start.citations) emit("citation", { ...base, ...this.citationView(ct) });
      if (start.text) emit("text", { ...base, text: start.text });
      for (const l of start.labels) emit("label", { ...base, ...l });
    };

    // 10 and 11. Provider stream through screened release; one regeneration on a hit, then withhold (BND-27).
    const checks: CheckEvent[] = [...(prior?.checkEvents ?? [])];
    let released = start.text;
    let citations: TurnCitation[] = [...start.citations];
    let labels: TurnLabel[] = [...start.labels];
    let result: AttemptResult | null = null;
    let model: string | null = prior?.model ?? null;
    let lost: "access" | "boundary" | null = null;
    let again: ReleaseHit["kind"] | null = null;
    const names =
      reader.explain && this.d.bounded.screened(prep.b)
        ? namesUsed(c.scope.bookIds.flatMap((id) => this.d.bounded.text(prep.b, id).map((x) => x.text)))
        : null;
    for (const attempt of [0, 1] as const) {
      lost = this.stillInBounds(userId, c, prep) ?? (this.stillKnown(userId, c, prep) ? null : "boundary");
      if (lost) {
        active.abort.abort();
        result = { status: "failed", hit: null, finishReason: null, model, error: null };
        break;
      }
      const newScreen = this.d.bounded.screen(prep.b);
      const release = new Release({
        bounded: this.d.bounded,
        boundary: prep.b,
        citationMap: assembly.citationMap,
        outsideAllowed: prep.keepOutside,
        screen: newScreen ? newScreen() : null,
        ...(prior ? { prior: { text: start.text, lastHandle } } : {}),
      });
      // An author's answer rests on what the author wrote, paragraph by paragraph (PHIL-7, G1).
      const rel =
        prep.identity === "author"
          ? new GroundedRelease(release, {
              last: attempt === 1,
              supports: (x) =>
                this.d.bounded.selection(prep.b, x.bookId, { start: x.start, end: x.end })?.apparatus === false,
              ...(prior ? { prior: start.text } : {}),
            })
          : reader.explain
            ? new ExplainRelease(release, {
                outsideDate: prep.keepOutside ? String(this.d.clock.now().getUTCFullYear()) : null,
                names,
                words: reader.selection?.exact ?? "",
                // The selection alone shows that the words are there, not what they mean.
                supports: (x) =>
                  assembly.citationMap.some(
                    // A continuation's numbers go on from the ones already shown.
                    (m) => m.handle + (prior ? lastHandle : 0) === x.handle && m.kind !== "selection",
                  ),
                prior: start.text,
              })
            : release;
      citations = [...start.citations];
      labels = [...start.labels];
      const parts: Part[] = [
        ...assembly.parts,
        ...(prior
          ? [
              {
                kind: "history" as const,
                speaker: "assistant" as const,
                text: draftText(start.text),
              },
              { kind: "system" as const, text: continueInstruction },
            ]
          : []),
        ...(attempt === 0
          ? []
          : [
              {
                kind: "system" as const,
                text:
                  again !== "ungrounded"
                    ? regenerateInstruction
                    : reader.explain
                      ? explainGroundingInstruction
                      : groundingInstruction,
              },
            ]),
      ];
      const onEvents = (evs: ReleaseEvent[]): void => {
        // Nothing more is released once the reader has lost a book in scope or the boundary moved under
        // the answer; what was released is retracted (B3, B5, D26).
        if (lost) return;
        if (evs.some((e) => e.type === "text")) lost = this.stillInBounds(userId, c, prep);
        if (lost) {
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
      result = await this.attempt(userId, c, reply, parts, rel, onEvents, active.abort.signal, prep.turnScope);
      if (lost) break;
      model = result.model ?? model;
      if (!result.hit) break;
      const hit = result.hit;
      again = hit.kind;
      const last = attempt === 1;
      const kind: CheckEvent["kind"] =
        hit.kind === "ungrounded"
          ? last
            ? "ungrounded-withheld"
            : "ungrounded-regenerated"
          : hit.kind === "reveal"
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
            : { kind, reason: hit.kind },
      );
      this.d.log.info("screen hit", { turnId: reply.id, kind, ...(hit.kind === "term" ? { termId: hit.termId } : {}) });
      if (released !== start.text) retract("screen");
      released = start.text;
      citations = [...start.citations];
      labels = [...start.labels];
      if (last) {
        if (prior) {
          // A continuation that cannot be told without going past the reader keeps what was already said.
          result = { ...result, status: "truncated", hit: null };
        } else {
          emit("safety", { ...base, kind: "withheld", ...withheldAs(checks) });
          result = { ...result, status: "withheld" };
        }
      }
    }
    if (lost) {
      if (released !== start.text || prior) emit("reset", { ...base, reason: lost });
      released = "";
      citations = [];
      labels = [];
      this.d.store.updateTurn(reply.id, { text: "" });
      result = {
        ...result!,
        status: "failed",
        hit: null,
        error:
          lost === "access"
            ? { code: "book-unavailable", message: "This book is no longer on your shelves." }
            : { code: "boundary-changed", message: "Where you are in the book changed; ask again." },
      };
      checks.push({ kind: lost === "access" ? "access-lost" : "boundary-changed" });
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
    // Usage and cost come from the same call records: every call of the turn, failures and retries included.
    const u = this.d.records.usageOf(reply.id);
    const usage = { inputTokens: u.inputTokens, outputTokens: u.outputTokens };
    const cost = u.costMicros === null ? null : u.costMicros / 1_000_000;
    // A continuation that added nothing leaves the answer as it was, so it keeps the stamp it had.
    const unchanged =
      prior !== null &&
      released === start.text &&
      citations.length === start.citations.length &&
      labels.length === start.labels.length;
    finish(status, {
      ...(unchanged
        ? {
            boundaryAt: prior.boundaryAt,
            boundaryMode: prior.boundaryMode,
            boundaryLabels: prior.boundaryLabels,
          }
        : {}),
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

  /** One provider stream through one release. */
  private async attempt(
    userId: string,
    c: Conversation,
    reply: Turn,
    parts: Part[],
    rel: Pick<Release, "push" | "end">,
    onEvents: (e: ReleaseEvent[]) => void,
    signal: AbortSignal,
    scope: TurnScope,
  ): Promise<AttemptResult> {
    let finishReason: string | null = null;
    let model: string | null = null;
    const maxOutputTokens = (() => {
      try {
        return Math.min(recipes.chat.budget.maxOutputTokens, this.d.ai.capabilities("chat").maxOutput);
      } catch {
        return recipes.chat.budget.maxOutputTokens;
      }
    })();
    // The turn's own scope: the same payer, id and call cap as classification and retrieval (AI-19, AI-20).
    const ctx = {
      ...turnFields(scope),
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
      // An answer that was stopped, cut off or failed before any of it could be shown is just that.
      const hit = end.hit?.kind === "ungrounded" && status !== "complete" ? null : (end.hit ?? null);
      return { status, hit, finishReason, model, error };
    };
    try {
      for await (const ev of this.d.ai.stream(ctx, { parts, maxOutputTokens })) {
        if (signal.aborted) return flush("stopped", null);
        if (ev.type === "delta") {
          const s = rel.push(ev.text);
          onEvents(s.events);
          if (s.hit) return { status: "failed", hit: s.hit, finishReason, model, error: null };
        } else if (ev.type === "end") {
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
        if (e.code === "CapReached")
          return flush("failed", { code: "turn-cap", message: "This answer needed too many attempts; try again." });
      }
      return flush("failed", { code: "provider-error", message: "The AI provider failed; try again." });
    }
  }
}
