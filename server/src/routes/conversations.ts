// SPDX-License-Identifier: AGPL-3.0-only
// Conversation routes (conversation §6.1): voices, conversations, turns as server-sent events, stop,
// regenerate, variants, delete, resume and export. Every route works for the signed-in user only (P1);
// the client sends ids, text, ranges and its visible range, never history, a boundary or book text
// (CONV-I2).
import type { Locator } from "@lore/api";
import type { BoundaryMode, PositionHint } from "../boundary/service.ts";
import { boundaryModes, boundaryProblem } from "../boundary/service.ts";
import type { UnitFocus } from "../context/assemble.ts";
import { ConversationError, type ConversationEngine, type TurnEvent } from "../conversation/engine.ts";
import { openSse } from "../http/sse.ts";
import { ProblemError, problems } from "../http/problem.ts";
import type { RequestContext, RouteDef } from "../http/router.ts";
import { contextProblems } from "./context.ts";
import { me } from "./accounts.ts";

const idPattern = /^[A-Za-z0-9_-]{8,64}$/;

/** One spelling per code (D25); the context and boundary codes are reused where they mean the same. */
export function conversationProblem(e: unknown): ProblemError | null {
  if (!(e instanceof ConversationError)) return null;
  const p = (status: number, code: string, title: string, detail: string, headers: Record<string, string> = {}) => {
    const x = new ProblemError(status, `conversation.${code}`, title, detail, undefined, headers);
    const data = Object.fromEntries(Object.entries(e.data).filter(([k]) => k !== "cause"));
    if (Object.keys(data).length) x.extensions = data;
    return x;
  };
  switch (e.code) {
    case "not-found":
      return p(404, "not-found", "Not found", "There is no such conversation.");
    case "voice-unavailable":
      return p(409, "voice-unavailable", "That voice isn't available here", "Choose another voice.");
    case "voice-disabled":
      return p(
        409,
        "voice-disabled",
        "That voice or stance is switched off",
        "The person who runs this library has switched it off for this book. Choose another one.",
      );
    case "no-provider":
      return p(
        409,
        "no-provider",
        "AI isn't set up",
        "No AI model is set up for conversations yet. Reading and notes still work.",
      );
    case "budget-exhausted":
      return p(
        409,
        "budget-exhausted",
        "The AI budget is used up",
        "This instance's AI budget for the month is used up. An admin can raise it; it resets at the start of next month.",
      );
    case "rate-limited": {
      const at = typeof e.data["retryAt"] === "string" ? new Date(e.data["retryAt"]) : null;
      const secs = at ? Math.max(1, Math.ceil((at.getTime() - Date.now()) / 1000)) : 60;
      return p(429, "rate-limited", "Slow down a little", "You've sent a lot of messages. Try again shortly.", {
        "retry-after": String(secs),
      });
    }
    case "turn-in-progress":
      return p(409, "turn-in-progress", "Still answering", "Wait for the current reply to finish, or stop it.");
    case "input-too-long":
      return p(400, "input-too-long", "Message too long", "Shorten the message and send it again.");
    case "too-many-participants":
      return p(400, "too-many-participants", "Too many voices", "A conversation has one voice for now.");
    case "selection-invalid":
      return p(400, "selection-invalid", "That passage can't be used", "Select the passage again and retry.");
    case "selection-too-long":
      return p(
        400,
        "selection-too-long",
        "Too long to explain",
        "Select a word, a phrase or a sentence, or ask about the passage instead.",
      );
    case "position-unresolvable":
      return p(
        409,
        "position-unresolvable",
        "Can't find the page you're on",
        "The page on screen isn't in this edition of the book. Reopen the book and ask again.",
      );
    case "not-latest":
      return p(409, "not-latest", "Only the latest reply", "Only the latest reply can be changed.");
    case "collapsed":
      return p(
        409,
        "collapsed",
        "From later in the book",
        "That answer was written when you had read further. It comes back when you reach that point again.",
      );
    case "conflict":
      return p(409, "conflict", "Changed elsewhere", "The conversation changed. Reload it and try again.");
    case "boundary-unavailable": {
      const cause = e.data["cause"];
      const bp = boundaryProblem(cause);
      if (bp) return bp;
      return p(409, "boundary-unavailable", "Can't work out where you are", "Reopen the book and try again.");
    }
    case "selection-outside-boundary":
    case "selection-outside-horizon":
    case "selection-outside-scope":
    case "capability-missing":
    case "budget-refused":
    case "draft-outdated":
      return contextProblems[e.code]();
  }
}

function fail(e: unknown): never {
  throw conversationProblem(e) ?? e;
}

const isLocator = (v: unknown): v is Locator =>
  !!v &&
  typeof v === "object" &&
  typeof (v as Locator).blockId === "string" &&
  (v as Locator).blockId.length > 0 &&
  (v as Locator).blockId.length <= 200 &&
  Number.isInteger((v as Locator).offset) &&
  (v as Locator).offset >= 0;

function rangeOf(v: unknown, path: string): { bookId: string; start: Locator; end: Locator } | undefined {
  if (v === undefined || v === null) return undefined;
  const r = v as { bookId?: unknown; start?: unknown; end?: unknown };
  if (typeof r.bookId !== "string" || !isLocator(r.start) || !isLocator(r.end))
    throw problems.validation([{ path, code: "invalid" }]);
  return { bookId: r.bookId, start: r.start, end: r.end };
}

/** The unit asked about: `{ bookId, unitId, only }` (philosophy-and-essays §4.1). */
function focusOf(v: unknown): UnitFocus | undefined {
  if (v === undefined || v === null) return undefined;
  const f = v as { bookId?: unknown; unitId?: unknown; only?: unknown };
  const id = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 200;
  if (!id(f.bookId) || !id(f.unitId) || (f.only !== undefined && typeof f.only !== "boolean"))
    throw problems.validation([{ path: "unitFocus", code: "invalid" }]);
  return { bookId: f.bookId, unitId: f.unitId, ...(f.only ? { only: true } : {}) };
}

/**
 * The reader's visible range, versioned: `{ bookId, contentVersion, range: { start, end } }` (BND-1). The
 * content version is required, so a range from an older edition is carried forward or refused, never read
 * against the wrong text.
 */
export function positionOf(v: unknown): PositionHint | undefined {
  if (v === undefined || v === null) return undefined;
  const p = v as { bookId?: unknown; contentVersion?: unknown; range?: { start?: unknown; end?: unknown } };
  if (typeof p.contentVersion !== "string" || !p.contentVersion)
    throw problems.validation([{ path: "position.contentVersion", code: "required" }]);
  const r = rangeOf({ bookId: p.bookId, start: p.range?.start, end: p.range?.end }, "position");
  return r ? { bookId: r.bookId, contentVersion: p.contentVersion, range: { start: r.start, end: r.end } } : undefined;
}

/**
 * `?bookId=&version=&range=<blockId>.<offset>,<blockId>.<offset>`: the page on screen, as the reader route
 * writes it, with the content version it is in.
 */
export function visibleOf(q: URLSearchParams): { position?: PositionHint } {
  const bookId = q.get("bookId");
  const range = q.get("range");
  if (range === null) return {};
  // A page sent is never dropped quietly: the answer would come from a place the client did not mean.
  if (!bookId) throw problems.validation([{ path: "bookId", code: "required" }]);
  const contentVersion = q.get("version");
  if (!contentVersion) throw problems.validation([{ path: "version", code: "required" }]);
  const at = (v: string | undefined): Locator | null => {
    if (!v) return null;
    const dot = v.lastIndexOf(".");
    const offset = Number(v.slice(dot + 1));
    return dot > 0 && Number.isInteger(offset) && offset >= 0 ? { blockId: v.slice(0, dot), offset } : null;
  };
  const [a, b] = range.split(",");
  const start = at(a);
  const end = at(b);
  if (!start || !end) throw problems.validation([{ path: "range", code: "invalid" }]);
  return { position: { bookId, contentVersion, range: { start, end } } };
}

function modeOf(v: unknown, path = "boundaryMode"): BoundaryMode {
  if (typeof v !== "string" || !(boundaryModes as readonly string[]).includes(v))
    throw problems.validation([{ path, code: "invalid" }]);
  return v as BoundaryMode;
}

function body(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw problems.validation([{ path: "", code: "invalid" }]);
  return v as Record<string, unknown>;
}

/** Writes a turn's events as SSE. The turn goes on if the client leaves (CONV-16). */
async function stream(
  ctx: RequestContext,
  shutdown: AbortSignal,
  events: AsyncIterable<TurnEvent>,
): Promise<{ streamed: true }> {
  const sse = openSse(ctx.res, { shutdown });
  try {
    for await (const e of events) {
      if (sse.closed) break;
      sse.send(e.event, e.data, e.id);
    }
  } catch (err) {
    const p = conversationProblem(err);
    if (p)
      sse.error({
        type: "about:blank",
        status: p.status,
        code: p.code,
        title: p.title,
        ...(p.detail ? { detail: p.detail } : {}),
      });
    else ctx.log.error("turn stream failed", { error: (err as Error).message });
  }
  sse.end();
  return { streamed: true };
}

/** The page on screen in the book the path names. */
/** The same on a route that names its book in the path. */
export function visible(ctx: RequestContext): PositionHint | undefined {
  const q = new URLSearchParams(ctx.url.searchParams);
  q.set("bookId", ctx.params["bookId"]!);
  return visibleOf(q).position;
}

export function conversationRoutes(d: { engine: ConversationEngine }): RouteDef[] {
  const e = d.engine;
  return [
    {
      method: "GET",
      path: "/api/v1/books/{bookId}/voices",
      access: "user",
      operationId: "listVoices",
      handler: (ctx) => {
        const mode = modeOf(ctx.url.searchParams.get("mode") ?? "follow", "mode");
        try {
          return { status: 200, json: e.listVoices(me(ctx).userId, [ctx.params["bookId"]!], mode, visible(ctx)) };
        } catch (err) {
          fail(err);
        }
      },
    },
    {
      method: "POST",
      path: "/api/v1/voices/{voiceId}/notice-seen",
      access: "user",
      operationId: "voiceNoticeSeen",
      handler: (ctx) => {
        const id = ctx.params["voiceId"]!;
        if (id.length > 300) throw problems.validation([{ path: "voiceId", code: "invalid" }]);
        e.noticeSeen(me(ctx).userId, id);
        return { status: 204 };
      },
    },
    {
      method: "POST",
      path: "/api/v1/conversations",
      access: "user",
      operationId: "createConversation",
      handler: async (ctx) => {
        const b = body(await ctx.body());
        const id = b["id"];
        if (typeof id !== "string" || !idPattern.test(id)) throw problems.validation([{ path: "id", code: "invalid" }]);
        const bookIds = b["bookIds"];
        if (
          !Array.isArray(bookIds) ||
          // One book per conversation until collection scope arrives (collections come later).
          bookIds.length !== 1 ||
          bookIds.some((x) => typeof x !== "string")
        )
          throw problems.validation([{ path: "bookIds", code: "invalid" }]);
        const purpose = b["purpose"] ?? "chat";
        if (purpose !== "chat" && purpose !== "explain")
          throw problems.validation([{ path: "purpose", code: "invalid" }]);
        // Explanations always come from the book, as a tutor (CONV-47).
        const participants =
          purpose === "explain" ? [{ voiceId: `book:${bookIds[0]}`, stance: "tutor" }] : b["participants"];
        if (
          !Array.isArray(participants) ||
          participants.some(
            (p) =>
              !p ||
              typeof (p as { voiceId?: unknown }).voiceId !== "string" ||
              ((p as { stance?: unknown }).stance !== undefined &&
                typeof (p as { stance?: unknown }).stance !== "string"),
          )
        )
          throw problems.validation([{ path: "participants", code: "invalid" }]);
        const position = positionOf(b["position"]);
        try {
          const r = e.create(me(ctx).userId, {
            id,
            bookIds: bookIds as string[],
            participants: participants as { voiceId: string; stance?: string }[],
            boundaryMode: modeOf(b["boundaryMode"] ?? "follow"),
            purpose,
            ...(position ? { position } : {}),
          });
          return { status: 201, json: r };
        } catch (err) {
          fail(err);
        }
      },
    },
    {
      method: "GET",
      path: "/api/v1/conversations",
      access: "user",
      operationId: "listConversations",
      handler: (ctx) => {
        const q = ctx.url.searchParams;
        const limit = Math.min(100, Math.max(1, Number(q.get("limit") ?? 50) || 50));
        const cursor = q.get("cursor");
        let before: { at: string; id: string } | undefined;
        if (cursor) {
          const [at, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
          if (!at || !id) throw problems.validation([{ path: "cursor", code: "invalid" }]);
          before = { at, id };
        }
        const items = e.list(
          me(ctx).userId,
          {
            ...(q.get("bookId") ? { bookId: q.get("bookId")! } : {}),
            ...(q.get("voiceId") ? { voiceId: q.get("voiceId")! } : {}),
            limit: limit + 1,
            ...(before ? { before } : {}),
          },
          visibleOf(q).position,
        );
        const page = items.slice(0, limit);
        const last = page.at(-1)?.conversation;
        return {
          status: 200,
          json: {
            items: page.map((x) => ({ ...x.conversation, preview: x.preview })),
            nextCursor:
              items.length > limit && last
                ? Buffer.from(`${last.lastActivityAt}|${last.id}`).toString("base64url")
                : null,
          },
        };
      },
    },
    {
      method: "GET",
      path: "/api/v1/conversations/{conversationId}",
      access: "user",
      operationId: "getConversation",
      handler: (ctx) => {
        try {
          return {
            status: 200,
            json: e.transcript(me(ctx).userId, ctx.params["conversationId"]!, {
              includeLater: ctx.url.searchParams.get("includeLater") === "true",
              ...visibleOf(ctx.url.searchParams),
            }),
          };
        } catch (err) {
          fail(err);
        }
      },
    },
    {
      method: "PATCH",
      path: "/api/v1/conversations/{conversationId}",
      access: "user",
      operationId: "updateConversation",
      handler: async (ctx) => {
        const b = body(await ctx.body());
        const rev = b["expectedRevision"];
        if (!Number.isInteger(rev)) throw problems.validation([{ path: "expectedRevision", code: "required" }]);
        const title = b["title"];
        if (title !== undefined && (typeof title !== "string" || !title.trim() || title.length > 200))
          throw problems.validation([{ path: "title", code: "invalid" }]);
        const position = positionOf(b["position"]);
        const patch = {
          ...(title !== undefined ? { title: (title as string).trim() } : {}),
          ...(b["boundaryMode"] !== undefined ? { boundaryMode: modeOf(b["boundaryMode"]) } : {}),
        };
        try {
          return {
            status: 200,
            json: e.update(me(ctx).userId, ctx.params["conversationId"]!, rev as number, patch, position),
          };
        } catch (err) {
          fail(err);
        }
      },
    },
    {
      method: "DELETE",
      path: "/api/v1/conversations/{conversationId}",
      access: "user",
      operationId: "deleteConversation",
      handler: (ctx) => {
        try {
          e.delete(me(ctx).userId, ctx.params["conversationId"]!);
          return { status: 204 };
        } catch (err) {
          fail(err);
        }
      },
    },
    {
      method: "POST",
      path: "/api/v1/conversations/{conversationId}/turns",
      access: "user",
      operationId: "sendTurn",
      handler: async (ctx) => {
        const b = body(await ctx.body());
        const clientTurnId = b["clientTurnId"];
        if (typeof clientTurnId !== "string" || !idPattern.test(clientTurnId))
          throw problems.validation([{ path: "clientTurnId", code: "invalid" }]);
        const explain = b["explain"];
        if (explain !== undefined && typeof explain !== "boolean")
          throw problems.validation([{ path: "explain", code: "invalid" }]);
        const text = explain ? "" : b["text"];
        if (typeof text !== "string") throw problems.validation([{ path: "text", code: "required" }]);
        const stance = b["stance"];
        if (stance !== undefined && (typeof stance !== "string" || !stance || stance.length > 40))
          throw problems.validation([{ path: "stance", code: "invalid" }]);
        const textOnly = b["textOnly"];
        if (textOnly !== undefined && typeof textOnly !== "boolean")
          throw problems.validation([{ path: "textOnly", code: "invalid" }]);
        const unitFocus = focusOf(b["unitFocus"]);
        const selection = rangeOf(b["selection"], "selection");
        const position = positionOf(b["position"]);
        // Before the turn starts: one refused for too many open streams must not run, or be paid for.
        const shutdown = ctx.streamSignal();
        let r;
        try {
          r = await e.send(me(ctx).userId, ctx.params["conversationId"]!, {
            clientTurnId,
            text,
            ...(explain ? { explain } : {}),
            ...(stance !== undefined ? { stance } : {}),
            ...(unitFocus ? { unitFocus } : {}),
            ...(textOnly ? { textOnly } : {}),
            ...(selection ? { selection } : {}),
            ...(position ? { position } : {}),
          });
        } catch (err) {
          fail(err);
        }
        return stream(ctx, shutdown, r.events);
      },
    },
    {
      method: "GET",
      path: "/api/v1/conversations/{conversationId}/turns/{turnId}/events",
      access: "user",
      operationId: "resumeTurn",
      handler: (ctx) => {
        const raw = ctx.req.headers["last-event-id"] ?? ctx.url.searchParams.get("after") ?? "0";
        const after = Number(Array.isArray(raw) ? raw[0] : raw);
        if (!Number.isInteger(after) || after < 0) throw problems.validation([{ path: "after", code: "invalid" }]);
        // Authorized before the stream opens: the owner, the turn in this conversation, the book still
        // theirs and the reply inside where they are now (B5, P1, P2).
        let events;
        const shutdown = ctx.streamSignal();
        try {
          const visible = visibleOf(ctx.url.searchParams);
          events = e.openTurn(
            me(ctx).userId,
            ctx.params["conversationId"]!,
            ctx.params["turnId"]!,
            after,
            visible.position,
          );
        } catch (err) {
          fail(err);
        }
        return stream(ctx, shutdown, events);
      },
    },
    {
      method: "POST",
      path: "/api/v1/conversations/{conversationId}/turns/{turnId}/stop",
      access: "user",
      operationId: "stopTurn",
      handler: async (ctx) => {
        try {
          const stopped = e.stop(me(ctx).userId, ctx.params["conversationId"]!, ctx.params["turnId"]!);
          if (stopped) await e.settled(ctx.params["turnId"]!);
          return { status: 200, json: { stopped } };
        } catch (err) {
          fail(err);
        }
      },
    },
    {
      method: "POST",
      path: "/api/v1/conversations/{conversationId}/turns/{turnId}/regenerate",
      access: "user",
      operationId: "regenerateTurn",
      handler: async (ctx) => {
        const b = body((await ctx.body()) ?? {});
        const position = positionOf(b["position"]);
        const shutdown = ctx.streamSignal();
        let r;
        try {
          r = await e.regenerate(me(ctx).userId, ctx.params["conversationId"]!, ctx.params["turnId"]!, position);
        } catch (err) {
          fail(err);
        }
        return stream(ctx, shutdown, r.events);
      },
    },
    {
      method: "POST",
      path: "/api/v1/conversations/{conversationId}/turns/{turnId}/continue",
      access: "user",
      operationId: "continueTurn",
      handler: async (ctx) => {
        const b = body((await ctx.body()) ?? {});
        const position = positionOf(b["position"]);
        const shutdown = ctx.streamSignal();
        let r;
        try {
          r = await e.continue(me(ctx).userId, ctx.params["conversationId"]!, ctx.params["turnId"]!, position);
        } catch (err) {
          fail(err);
        }
        return stream(ctx, shutdown, r.events);
      },
    },
    {
      method: "POST",
      path: "/api/v1/conversations/{conversationId}/turns/{turnId}/select",
      access: "user",
      operationId: "selectVariant",
      handler: (ctx) => {
        try {
          e.selectVariant(me(ctx).userId, ctx.params["conversationId"]!, ctx.params["turnId"]!);
          return { status: 204 };
        } catch (err) {
          fail(err);
        }
      },
    },
    {
      method: "DELETE",
      path: "/api/v1/conversations/{conversationId}/turns/{turnId}",
      access: "user",
      operationId: "deleteTurn",
      handler: (ctx) => {
        try {
          e.deleteExchange(me(ctx).userId, ctx.params["conversationId"]!, ctx.params["turnId"]!);
          return { status: 204 };
        } catch (err) {
          fail(err);
        }
      },
    },
    {
      method: "GET",
      path: "/api/v1/conversations/{conversationId}/export",
      access: "user",
      operationId: "exportConversation",
      handler: (ctx) => {
        const format = ctx.url.searchParams.get("format") ?? "markdown";
        if (format !== "markdown" && format !== "json")
          throw problems.validation([{ path: "format", code: "invalid" }]);
        try {
          const text = e.exportOne(me(ctx).userId, ctx.params["conversationId"]!, format);
          const id = ctx.params["conversationId"]!;
          return {
            status: 200,
            text,
            headers: {
              "content-type": format === "json" ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8",
              "content-disposition": `attachment; filename="conversation-${id}.${format === "json" ? "json" : "md"}"`,
            },
          };
        } catch (err) {
          fail(err);
        }
      },
    },
  ];
}
