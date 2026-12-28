// SPDX-License-Identifier: AGPL-3.0-only
// The conversation API in the browser (conversation §6): voices, conversations and turns. A turn's reply
// arrives as server-sent events over a POST; this module reads the stream and hands each event on. The
// client sends ids, the reader's words, ranges and the page on screen; never history, a boundary or book
// text (CONV-I2, B1).
import type { Locator } from "@lore/api";
import type { Problem } from "#lib/types.ts";

export type BoundaryMode = "follow" | "furthest" | "whole" | "up-to-here";

export interface Header {
  mode: BoundaryMode;
  books: {
    bookId: string;
    label: string;
    kind: string;
    policy: string;
    signpostForward: boolean;
    /** Set when the page on screen runs past what can be used: where answers stop. */
    pageUsableTo?: Locator;
  }[];
  overrides: { mode: BoundaryMode; confirm: boolean }[];
  simulationLabel: string;
}

export interface Voice {
  id: string;
  bookId: string;
  displayName: string;
  identityKind: string;
  stances: string[];
  defaultStance: string;
  description: string;
  simulationLabel: string;
  /** For an author, who translated the book: the quotations are their wording (PHIL-7). */
  translators: string[];
  /** The note beside a real person's voice (S1, S2). */
  realPersonLabel: string | null;
  available: boolean;
  unavailableReason: string | null;
  degraded: string[];
  /** The stances whose answers may add marked arguments from outside the book now (G3). */
  outsideStances: string[];
  /** Whether this reader has seen the voice's simulation note (CONV-34). */
  noticeSeen: boolean;
}

export interface Conversation {
  id: string;
  /** `explain` for the reader's explanations of this book (CONV-47). */
  purpose: "chat" | "explain";
  participants: { id: string; voiceId: string; identity: { kind: string; ref: string }; stance: string }[];
  scope: { bookIds: string[] };
  boundaryMode: BoundaryMode;
  title: string;
  titleCustom: boolean;
  revision: number;
  createdAt: string;
  lastActivityAt: string;
  preview?: { text: string | null; later: boolean };
}

/** An essay, entry or other unit of a book, as readers know it. */
export interface UnitName {
  id: string;
  kind: string;
  label: string | null;
  title: string | null;
}

/** Who a conversation's voice is at the reader's place now; no name when it cannot speak here. */
export interface Speaker {
  participantId: string;
  voiceId: string;
  displayName: string | null;
  /** An author's name when the conversation began, shown when that voice is gone. */
  recordedName?: string | null;
  outsideStances: string[];
  stance: string;
  stances: string[];
  translators: string[];
  realPersonLabel: string | null;
}

export interface Citation {
  handle: number;
  bookId: string;
  range: { start: Locator; end: Locator } | null;
  unit?: UnitName | null;
  labels: ("ahead" | "not-started")[];
  text: string;
  orphaned: boolean;
}

export interface Label {
  kind: "quotation-verified" | "paraphrase" | "outside-knowledge" | "signpost" | "simulation";
  from: number;
  to: number;
  handle?: number;
  date?: string;
}

export type TurnStatus =
  "streaming" | "complete" | "stopped" | "truncated" | "blocked" | "withheld" | "failed" | "crisis";

export interface Turn {
  id: string;
  author: "reader" | "voice" | "lore";
  participantId: string | null;
  replyTo: string | null;
  variantIndex: number;
  selected: boolean;
  status: TurnStatus;
  /** The way of talking the reply was made in, or the question asked for (PHIL-8). */
  stance: string | null;
  /** On the reader's turn: it asked what its selection means, in Lore's words (CONV-47). */
  explain: boolean;
  unitFocus: { bookId: string; only: boolean; unit: UnitName | null } | null;
  collapsed: boolean;
  text: string | null;
  selection: {
    bookId: string;
    range: { start: Locator; end: Locator } | null;
    exact: string;
    orphaned: boolean;
  } | null;
  citations: Citation[];
  labels: Label[];
  boundaryMode: BoundaryMode;
  simulationLabel: string | null;
  /** Why a withheld answer is not shown. */
  withheldReason?: "boundary" | "ungrounded" | null;
  createdAt: string;
  /** Client only: a safety message shown with the turn (crisis, withheld, blocked). */
  safety?: { kind: string; message: string; resources?: string; reason?: string };
  /** Client only: the answer was taken back to be written again within the boundary (BND-27). */
  rewriting?: boolean;
  /** Client only: the last error, with whether a retry may help. */
  error?: { code: string; message: string; retry: boolean };
}

export interface Transcript {
  conversation: Conversation;
  header: Header;
  voices: Speaker[];
  turns: Turn[];
  banners: { kind: "gone-back" | "read-on"; label: string; hidden?: number }[];
  active: string | null;
}

export interface StreamEvent {
  id: number;
  event: string;
  data: Record<string, unknown>;
}

export type Result<T> = { ok: true; data: T } | { ok: false; status: number; problem: Problem };

const enc = encodeURIComponent;

async function call<T>(method: string, path: string, body?: unknown): Promise<Result<T>> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    return { ok: false, status: 0, problem: { code: "server.unavailable", title: "", status: 0 } };
  }
  if (res.status === 204) return { ok: true, data: null as T };
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : undefined;
  if (!res.ok) {
    const p = (json ?? { code: "server.internal", title: "" }) as Problem;
    const retry = Number(res.headers.get("retry-after"));
    if (Number.isFinite(retry) && retry > 0) p.retryAfterSeconds = retry;
    return { ok: false, status: res.status, problem: p };
  }
  return { ok: true, data: json as T };
}

/** A new client-generated id (CONV-10, CONV-11). */
export function newId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `${prefix}${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** `<blockId>.<offset>,<blockId>.<offset>`: the reader route's `range` (WEB-29). */
export function formatRange(r: { start: Locator; end: Locator }): string {
  return `${r.start.blockId}.${r.start.offset},${r.end.blockId}.${r.end.offset}`;
}

export function parseRange(v: string | null): { start: Locator; end: Locator } | undefined {
  if (!v) return undefined;
  const parts = v.split(",");
  if (parts.length !== 2) return undefined;
  const at = (s: string): Locator | undefined => {
    const dot = s.lastIndexOf(".");
    const offset = Number(s.slice(dot + 1));
    return dot > 0 && Number.isInteger(offset) && offset >= 0 ? { blockId: s.slice(0, dot), offset } : undefined;
  };
  const start = at(parts[0]!);
  const end = at(parts[1]!);
  return start && end ? { start, end } : undefined;
}

export interface Visible {
  bookId: string;
  /** The content version the range is in: the server refuses a range it cannot place (CONV-17). */
  contentVersion: string;
  range: { start: Locator; end: Locator };
}

export const conversationApi = {
  voices: (bookId: string, mode: BoundaryMode = "follow", visible?: Visible | null) => {
    const q = new URLSearchParams({ mode });
    if (visible && visible.bookId === bookId) {
      q.set("version", visible.contentVersion);
      q.set("range", formatRange(visible.range));
    }
    return call<{ header: Header; voices: Voice[]; memoryNotice: { id: string } | null }>(
      "GET",
      `/api/v1/books/${enc(bookId)}/voices?${q}`,
    );
  },
  list: (bookId: string, visible?: Visible | null) => {
    const q = new URLSearchParams({ bookId });
    if (visible && visible.bookId === bookId) {
      q.set("version", visible.contentVersion);
      q.set("range", formatRange(visible.range));
    }
    return call<{ items: Conversation[]; nextCursor: string | null }>("GET", `/api/v1/conversations?${q}`);
  },
  create: (bookId: string, voiceId: string, stance: string, mode: BoundaryMode = "follow", visible?: Visible | null) =>
    call<{ conversation: Conversation; header: Header }>("POST", "/api/v1/conversations", {
      id: newId("c"),
      bookIds: [bookId],
      participants: [{ voiceId, stance }],
      boundaryMode: mode,
      ...(visible ? { position: visible } : {}),
    }),
  /** The reader's explanations for a book (CONV-47): the server keeps one and returns it. */
  explanations: (bookId: string, visible?: Visible | null) =>
    call<{ conversation: Conversation; header: Header }>("POST", "/api/v1/conversations", {
      id: newId("c"),
      bookIds: [bookId],
      purpose: "explain",
      ...(visible ? { position: visible } : {}),
    }),
  transcript: (id: string, visible?: Visible | null, includeLater = false) => {
    const q = new URLSearchParams();
    if (includeLater) q.set("includeLater", "true");
    if (visible) {
      q.set("bookId", visible.bookId);
      q.set("version", visible.contentVersion);
      q.set("range", formatRange(visible.range));
    }
    return call<Transcript>("GET", `/api/v1/conversations/${enc(id)}?${q}`);
  },
  update: (
    id: string,
    revision: number,
    patch: { title?: string; boundaryMode?: BoundaryMode },
    visible?: Visible | null,
  ) =>
    call<{ conversation: Conversation; header: Header }>("PATCH", `/api/v1/conversations/${enc(id)}`, {
      expectedRevision: revision,
      ...patch,
      ...(visible ? { position: visible } : {}),
    }),
  remove: (id: string) => call<null>("DELETE", `/api/v1/conversations/${enc(id)}`),
  stop: (id: string, turnId: string) =>
    call<{ stopped: boolean }>("POST", `/api/v1/conversations/${enc(id)}/turns/${enc(turnId)}/stop`),
  select: (id: string, turnId: string) =>
    call<null>("POST", `/api/v1/conversations/${enc(id)}/turns/${enc(turnId)}/select`),
  deleteExchange: (id: string, readerTurnId: string) =>
    call<null>("DELETE", `/api/v1/conversations/${enc(id)}/turns/${enc(readerTurnId)}`),
  noticeSeen: (voiceId: string) => call<null>("POST", `/api/v1/voices/${enc(voiceId)}/notice-seen`),
  exportUrl: (id: string, format: "markdown" | "json") => `/api/v1/conversations/${enc(id)}/export?format=${format}`,
};

/** Splits an SSE byte stream into events (id, event, data). Comments (heartbeats) are skipped. */
export class SseParser {
  private buf = "";
  push(chunk: string): StreamEvent[] {
    this.buf += chunk.replace(/\r\n?/g, "\n");
    const out: StreamEvent[] = [];
    let i: number;
    while ((i = this.buf.indexOf("\n\n")) >= 0) {
      const frame = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 2);
      let id = 0;
      let event = "message";
      const data: string[] = [];
      for (const line of frame.split("\n")) {
        if (line.startsWith(":")) continue;
        const c = line.indexOf(":");
        const k = c < 0 ? line : line.slice(0, c);
        const v = c < 0 ? "" : line.slice(c + 1).replace(/^ /, "");
        if (k === "id") id = Number(v) || 0;
        else if (k === "event") event = v;
        else if (k === "data") data.push(v);
      }
      if (!data.length) continue;
      try {
        out.push({ id, event, data: JSON.parse(data.join("\n")) as Record<string, unknown> });
      } catch {
        // A malformed frame is skipped; the transcript reload shows the stored turn.
      }
    }
    return out;
  }
}

/** What a turn's stream came to: whether it reached its end, and the last event the client has. */
export interface StreamEnd {
  /** True once the `done` event arrived: the reply is stored in its final state. */
  ended: boolean;
  last: number;
  turnId: string | null;
}

async function open(
  method: "GET" | "POST",
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Result<ReadableStreamDefaultReader<string>>> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: { accept: "text/event-stream", ...(method === "POST" ? { "content-type": "application/json" } : {}) },
      ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
      ...(signal ? { signal } : {}),
    });
  } catch {
    return { ok: false, status: 0, problem: { code: "server.unavailable", title: "", status: 0 } };
  }
  if (!res.ok || !res.headers.get("content-type")?.startsWith("text/event-stream")) {
    const text = await res.text();
    let p: Problem;
    try {
      p = (text ? JSON.parse(text) : { code: "server.internal", title: "" }) as Problem;
    } catch {
      p = { code: "server.internal", title: "", status: res.status };
    }
    const retry = Number(res.headers.get("retry-after"));
    if (Number.isFinite(retry) && retry > 0) p.retryAfterSeconds = retry;
    return { ok: false, status: res.status, problem: p };
  }
  return { ok: true, data: res.body!.pipeThrough(new TextDecoderStream()).getReader() };
}

/**
 * Sends a turn (or regenerates, continues or follows one) and reads its stream (CONV-16). Before the
 * stream opens the server answers refusals as problems, which come back as `{ ok: false }`. If the
 * connection drops before the `done` event, it reconnects with the last event id a few times; a reply
 * that has finished meanwhile is replayed from the start after a `reset` event.
 */
export async function streamTurn(
  path: string,
  body: unknown,
  onEvent: (e: StreamEvent) => void,
  opts: {
    method?: "GET" | "POST";
    signal?: AbortSignal;
    /** Where to pick the stream up again after a drop. */
    resume?: (turnId: string, after: number) => string;
    wait?: (ms: number) => Promise<void>;
  } = {},
): Promise<Result<StreamEnd>> {
  const end: StreamEnd = { ended: false, last: 0, turnId: null };
  const wait = opts.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let first = await open(opts.method ?? "POST", path, body, opts.signal);
  if (!first.ok) return first;
  let reader: ReadableStreamDefaultReader<string> | null = first.data;
  let attempt = 0;
  while (reader) {
    const parser = new SseParser();
    let progressed = false;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const e of parser.push(value)) {
          if (e.id > 0) end.last = e.id;
          const t = e.data["turnId"];
          if (typeof t === "string" && !end.turnId) end.turnId = t;
          if (e.event === "done") end.ended = true;
          progressed = true;
          onEvent(e);
        }
      }
    } catch {
      // The connection dropped: picked up again below from the last event id.
    }
    if (end.ended || opts.signal?.aborted || !opts.resume || !end.turnId) break;
    attempt = progressed ? 0 : attempt + 1;
    if (attempt > 4) break;
    await wait(250 * 2 ** attempt);
    first = await open("GET", opts.resume(end.turnId, end.last), undefined, opts.signal);
    reader = first.ok ? first.data : null;
    if (!first.ok) break;
  }
  return { ok: true, data: end };
}

export const turnPath = (id: string) => `/api/v1/conversations/${enc(id)}/turns`;
export const regeneratePath = (id: string, turnId: string) =>
  `/api/v1/conversations/${enc(id)}/turns/${enc(turnId)}/regenerate`;
export const continuePath = (id: string, turnId: string) =>
  `/api/v1/conversations/${enc(id)}/turns/${enc(turnId)}/continue`;
export const resumePath = (id: string, turnId: string, after: number) =>
  `/api/v1/conversations/${enc(id)}/turns/${enc(turnId)}/events?after=${after}`;
