// SPDX-License-Identifier: AGPL-3.0-only
// Sync protocol routes (sync-and-offline §6): pull, push, change hints, registered types; reading state
// operations (§4.3); and the admin activity log (SRV-39a).
import type { DatabaseSync } from "node:sqlite";
import { problems } from "../http/problem.ts";
import type { RequestContext, RouteDef } from "../http/router.ts";
import { openSse } from "../http/sse.ts";
import type { Settings } from "../settings.ts";
import { type ActivityLog, decodeActivityCursor } from "../sync/activity.ts";
import type { ReadingService, ReadingWriter } from "../sync/reading.ts";
import { limits, type SyncService, syncProblems } from "../sync/service.ts";
import { me } from "./accounts.ts";

async function object(ctx: RequestContext): Promise<Record<string, unknown>> {
  const body = await ctx.body();
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw problems.validation([], "The body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}

/**
 * The writer for a request: the owner from the session (P1), after checking the owner the client expects
 * (SYNC-9). The expected owner is a guard, never an identity.
 */
function writer(db: DatabaseSync, ctx: RequestContext, expected: unknown): ReadingWriter {
  const p = me(ctx);
  if (typeof expected !== "string" || !expected)
    throw problems.validation([{ path: "expectedOwner", code: "required" }]);
  if (expected !== p.userId) throw syncProblems.ownerMismatch();
  const row = p.sessionId
    ? (db.prepare(`SELECT device_name FROM sessions WHERE id = ?`).get(p.sessionId) as
        { device_name: string | null } | undefined)
    : undefined;
  return { userId: p.userId, device: row?.device_name ?? null, sessionRef: p.sessionId ?? null };
}

export function syncRoutes(d: {
  db: DatabaseSync;
  sync: SyncService;
  reading: ReadingService;
  activity: ActivityLog;
  settings: Settings;
}): RouteDef[] {
  const { db, sync, reading, activity } = d;
  return [
    {
      method: "GET",
      path: "/api/v1/sync/changes",
      access: "user",
      operationId: "pullChanges",
      handler: (ctx) => {
        const q = ctx.url.searchParams;
        const w = writer(db, ctx, q.get("expectedOwner"));
        const types = q.get("types")?.split(",").filter(Boolean);
        const limitRaw = q.get("limit");
        const limit = limitRaw === null ? undefined : Number(limitRaw);
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > limits.pullMax))
          throw problems.validation([{ path: "limit", code: "invalid" }]);
        return {
          status: 200,
          json: sync.pull(w.userId, {
            cursor: q.get("cursor"),
            ...(types ? { types } : {}),
            ...(q.get("bookId") ? { bookId: q.get("bookId")! } : {}),
            ...(limit !== undefined ? { limit } : {}),
          }),
        };
      },
    },
    {
      method: "POST",
      path: "/api/v1/sync/push",
      access: "user",
      operationId: "pushChanges",
      handler: async (ctx) => {
        const body = await object(ctx);
        const w = writer(db, ctx, body["expectedOwner"]);
        const m = body["mutations"];
        if (!Array.isArray(m) || m.length === 0 || m.length > limits.mutationsPerPush)
          throw problems.validation([{ path: "mutations", code: "invalid" }]);
        return { status: 200, json: { results: sync.push(w, m) } };
      },
    },
    {
      method: "GET",
      path: "/api/v1/sync/hints",
      access: "user",
      operationId: "syncHints",
      handler: (ctx) => {
        const w = writer(db, ctx, ctx.url.searchParams.get("expectedOwner"));
        // The stream carries only the latest change number; clients pull (SYNC-42).
        const stream = openSse(ctx.res, { shutdown: ctx.streamSignal() });
        stream.send("changes", { changeNumber: sync.lastChange(w.userId) });
        const off = sync.onChange(w.userId, (n) => stream.send("changes", { changeNumber: n }));
        ctx.res.on("close", off);
        return { streamed: true };
      },
    },
    {
      method: "GET",
      path: "/api/v1/sync/types",
      access: "user",
      operationId: "listSyncTypes",
      handler: () => ({
        status: 200,
        json: {
          items: sync.registry.names().map((n) => {
            const t = sync.registry.get(n)!;
            return {
              name: t.name,
              clientCreate: t.clientCreate,
              clientWrite: t.clientWrite,
              fields: sync.registry.strategies(t),
              ...(t.open ? { openFields: t.open.merge } : {}),
              maxBodyBytes: t.maxBodyBytes,
            };
          }),
        },
      }),
    },
    {
      method: "GET",
      path: "/api/v1/books/{bookId}/reading",
      access: "user",
      operationId: "getReadingState",
      handler: (ctx) => {
        const w = writer(db, ctx, ctx.url.searchParams.get("expectedOwner"));
        return { status: 200, json: reading.state(w, ctx.params["bookId"]!) };
      },
    },
    {
      method: "POST",
      path: "/api/v1/books/{bookId}/reading/reports",
      access: "user",
      operationId: "reportReading",
      handler: async (ctx) => {
        const body = await object(ctx);
        const w = writer(db, ctx, body["expectedOwner"]);
        return { status: 200, json: reading.report(w, ctx.params["bookId"]!, body) };
      },
    },
    {
      method: "POST",
      path: "/api/v1/books/{bookId}/reading/mark-read",
      access: "user",
      operationId: "markReadUpTo",
      handler: async (ctx) => {
        const body = await object(ctx);
        const w = writer(db, ctx, body["expectedOwner"]);
        return { status: 200, json: reading.markRead(w, ctx.params["bookId"]!, body) };
      },
    },
    {
      method: "POST",
      path: "/api/v1/books/{bookId}/reading/move-back",
      access: "user",
      operationId: "moveProgressBack",
      handler: async (ctx) => {
        const body = await object(ctx);
        const w = writer(db, ctx, body["expectedOwner"]);
        return { status: 200, json: reading.moveBack(w, ctx.params["bookId"]!, body) };
      },
    },
    {
      method: "POST",
      path: "/api/v1/books/{bookId}/reading/start-again",
      access: "user",
      operationId: "startAgain",
      handler: async (ctx) => {
        const body = await object(ctx);
        const w = writer(db, ctx, body["expectedOwner"]);
        return { status: 200, json: reading.startAgain(w, ctx.params["bookId"]!, body) };
      },
    },
    {
      method: "GET",
      path: "/api/v1/admin/activity",
      access: "admin",
      operationId: "listActivity",
      handler: (ctx) => {
        const q = ctx.url.searchParams;
        const limit = Number(q.get("limit") ?? 50);
        if (!Number.isInteger(limit) || limit < 1 || limit > 200)
          throw problems.validation([{ path: "limit", code: "invalid" }]);
        const raw = q.get("cursor");
        const cursor = raw === null ? undefined : decodeActivityCursor(raw);
        if (cursor === null) throw problems.validation([{ path: "cursor", code: "invalid" }]);
        const page = activity.list({ limit, ...(cursor ? { cursor } : {}) });
        return {
          status: 200,
          json: { enabled: activity.enabled(), retentionDays: activity.retentionDays, ...page },
        };
      },
    },
    {
      method: "PUT",
      path: "/api/v1/admin/activity/settings",
      access: "admin",
      operationId: "updateActivitySettings",
      handler: async (ctx) => {
        const body = await object(ctx);
        if (typeof body["enabled"] !== "boolean") throw problems.validation([{ path: "enabled", code: "invalid" }]);
        d.settings.set("activity.logEnabled", body["enabled"], me(ctx).userId);
        return { status: 200, json: { enabled: activity.enabled(), retentionDays: activity.retentionDays } };
      },
    },
  ];
}
