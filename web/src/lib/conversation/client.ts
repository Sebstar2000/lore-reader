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
  available: boolean;
  unavailableReason: string | null;
  degraded: string[];
}

export interface Conversation {
  id: string;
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

export interface Citation {
  handle: number;
  bookId: string;
  range: { start: Locator; end: Locator } | null;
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
  createdAt: string;
  /** Client only: a safety message shown with the turn (crisis, withheld, blocked). */
  safety?: { kind: string; message: string; resources?: string };
  /** Client only: the last error, with whether a retry may help. */
  error?: { code: string; message: string; retry: boolean };
}

export interface Transcript {
  conversation: Conversation;
  header: Header;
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
  voices: (bookId: string, mode: BoundaryMode = "follow") =>
    call<{ header: Header; voices: Voice[] }>("GET", `/api/v1/books/${enc(bookId)}/voices?mode=${mode}`),
  list: (bookId: string) =>
    call<{ items: Conversation[]; nextCursor: string | null }>("GET", `/api/v1/conversations?bookId=${enc(bookId)}`),
  create: (bookId: string, voiceId: string, stance: string, mode: BoundaryMode = "follow") =>
    call<{ conversation: Conversation; header: Header }>("POST", "/api/v1/conversations", {
      id: newId("c"),
      bookIds: [bookId],
      participants: [{ voiceId, stance }],
      boundaryMode: mode,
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
  update: (id: string, revision: number, patch: { title?: string; boundaryMode?: BoundaryMode }) =>
    call<{ conversation: Conversation; header: Header }>("PATCH", `/api/v1/conversations/${enc(id)}`, {
      expectedRevision: revision,
      ...patch,
    }),
  remove: (id: string) => call<null>("DELETE", `/api/v1/conversations/${enc(id)}`),
  stop: (id: string, turnId: string) =>
    call<{ stopped: boolean }>("POST", `/api/v1/conversations/${enc(id)}/turns/${enc(turnId)}/stop`),
  select: (id: string, turnId: string) =>
    call<null>("POST", `/api/v1/conversations/${enc(id)}/turns/${enc(turnId)}/select`),
  deleteExchange: (id: string, readerTurnId: string) =>
    call<null>("DELETE", `/api/v1/conversations/${enc(id)}/turns/${enc(readerTurnId)}`),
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

/**
 * Sends a turn (or regenerates one) and reads its stream. Before the stream opens the server answers
 * refusals as problems, which come back as `{ ok: false }`.
 */
export async function streamTurn(
  path: string,
  body: unknown,
  onEvent: (e: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<Result<void>> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: path.endsWith("/events") ? "GET" : "POST",
      credentials: "same-origin",
      headers: { accept: "text/event-stream", "content-type": "application/json" },
      ...(path.endsWith("/events") ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
  } catch {
    return { ok: false, status: 0, problem: { code: "server.unavailable", title: "", status: 0 } };
  }
  if (!res.ok || !res.headers.get("content-type")?.startsWith("text/event-stream")) {
    const text = await res.text();
    const p = (text ? JSON.parse(text) : { code: "server.internal", title: "" }) as Problem;
    const retry = Number(res.headers.get("retry-after"));
    if (Number.isFinite(retry) && retry > 0) p.retryAfterSeconds = retry;
    return { ok: false, status: res.status, problem: p };
  }
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  const parser = new SseParser();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const e of parser.push(value)) onEvent(e);
    }
  } catch {
    // The connection dropped; the caller resumes from the last event id or reloads the transcript.
  }
  return { ok: true, data: undefined };
}

export const turnPath = (id: string) => `/api/v1/conversations/${enc(id)}/turns`;
export const regeneratePath = (id: string, turnId: string) =>
  `/api/v1/conversations/${enc(id)}/turns/${enc(turnId)}/regenerate`;
export const resumePath = (id: string, turnId: string, after: number) =>
  `/api/v1/conversations/${enc(id)}/turns/${enc(turnId)}/events?after=${after}`;
