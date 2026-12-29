// SPDX-License-Identifier: AGPL-3.0-only
// Ingestion admin operations (ingestion §6.1 to §6.4, ING-11 to ING-15, ING-29, ING-43): jobs with their
// estimates and actual costs, approval with an optional ceiling, cancel, an explicit start of a facet run,
// the per-book tier override, the stale list, and registry proposals and decisions. Admin only. The admin
// pages arrive at M28; until then these routes are the admin's interface.
//
// Nothing here reads book knowledge for a reader: the registry view is an admin tool over the active
// run, the same unbounded access the admin module has (review A12).
import type { DatabaseSync } from "node:sqlite";
import { ProblemError, problems } from "../http/problem.ts";
import type { RequestContext, RouteDef } from "../http/router.ts";
import { isJobError, type JobState, type JobView } from "../ingestion/jobs.ts";
import type { IngestionService } from "../ingestion/service.ts";
import type { Tier } from "../search/indexer.ts";
import { bookNotFound, canAccess } from "../access/books.ts";
import { spoilersRevealed } from "./policy.ts";
import { me } from "./accounts.ts";

async function object(ctx: RequestContext): Promise<Record<string, unknown>> {
  const body = await ctx.body();
  if (body === undefined) return {};
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw problems.validation([], "The body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}

function jobProblem(e: unknown): unknown {
  if (!isJobError(e)) return e;
  switch (e.code) {
    case "not_found":
      return problems.notFound();
    case "plan_changed":
      return new ProblemError(409, "ingestion.plan-changed", "The plan changed", e.message);
    case "budget_exceeded":
      return new ProblemError(409, "ingestion.budget-exceeded", "Over the budget", e.message);
    case "no_binding":
      return new ProblemError(409, "ingestion.no-binding", "No provider for this run", e.message);
    default:
      return new ProblemError(409, "ingestion.not-waiting", "The job is not waiting for this", e.message);
  }
}

const states: JobState[] = ["estimated", "queued", "running", "succeeded", "failed", "cancelled"];
const tiers: Tier[] = ["readable", "searchable", "full"];

export function ingestionRoutes(d: { ingestion: IngestionService; db: DatabaseSync }): RouteDef[] {
  const { ingestion } = d;
  const book = (ctx: RequestContext): string => {
    // A private book of another user answers as a missing one: its registry names what is in it.
    const id = ctx.params["ingestBookId"]!;
    if (!canAccess(d.db, me(ctx).userId, id)) throw bookNotFound();
    return id;
  };
  // The version id is a fingerprint of the text: for a private book the admin cannot open, it would confirm
  // a guess at which book it is (P2).
  const shown = (
    ctx: RequestContext,
    j: JobView,
  ): Omit<JobView, "contentVersion"> & { contentVersion: string | null } =>
    canAccess(d.db, me(ctx).userId, j.bookId) ? j : { ...j, contentVersion: null };
  const facet = (ctx: RequestContext): string => {
    const f = ctx.params["facet"]!;
    if (!ingestion.facets.has(f)) throw problems.notFound();
    return f;
  };
  const wrap =
    <T>(fn: (ctx: RequestContext) => Promise<T> | T) =>
    async (ctx: RequestContext): Promise<T> => {
      try {
        return await fn(ctx);
      } catch (e) {
        throw jobProblem(e);
      }
    };
  return [
    {
      method: "GET",
      path: "/api/v1/admin/ingestion/jobs",
      access: "admin",
      operationId: "listIngestionJobs",
      handler: (ctx) => {
        const q = ctx.url.searchParams;
        const state = q.get("state") as JobState | null;
        if (state && !states.includes(state)) throw problems.validation([{ path: "state", code: "invalid" }]);
        const limit = Number(q.get("limit") ?? 100);
        if (!Number.isInteger(limit) || limit < 1 || limit > 500)
          throw problems.validation([{ path: "limit", code: "invalid" }]);
        return {
          status: 200,
          json: {
            items: ingestion.jobs
              .list({
                ...(state ? { state } : {}),
                ...(q.get("bookId") ? { bookId: q.get("bookId")! } : {}),
                ...(q.get("kind") ? { kind: q.get("kind")! } : {}),
                limit,
              })
              .map((j) => shown(ctx, j)),
          },
        };
      },
    },
    {
      method: "GET",
      path: "/api/v1/admin/ingestion/jobs/{jobId}",
      access: "admin",
      operationId: "getIngestionJob",
      handler: wrap((ctx) => {
        const r = ingestion.report(ctx.params["jobId"]!);
        return { status: 200, json: { ...r, job: shown(ctx, r.job) } };
      }),
    },
    {
      method: "POST",
      path: "/api/v1/admin/ingestion/jobs/{jobId}/approve",
      access: "admin",
      operationId: "approveIngestionJob",
      handler: wrap(async (ctx) => {
        const b = await object(ctx);
        const ceiling = b["ceiling"];
        if (ceiling !== undefined && (typeof ceiling !== "number" || !Number.isFinite(ceiling) || ceiling < 0))
          throw problems.validation([{ path: "ceiling", code: "invalid" }]);
        const revision = b["revision"];
        if (revision !== undefined && (typeof revision !== "string" || revision.length > 100))
          throw problems.validation([{ path: "revision", code: "invalid" }]);
        return {
          status: 200,
          json: shown(
            ctx,
            ingestion.approve(
              ctx.params["jobId"]!,
              me(ctx).userId,
              ceiling as number | undefined,
              revision as string | undefined,
            ),
          ),
        };
      }),
    },
    {
      method: "GET",
      path: "/api/v1/admin/ingestion/jobs/{jobId}/preview",
      access: "admin",
      operationId: "previewIngestionJob",
      handler: wrap((ctx) => ({ status: 200, json: ingestion.preview(ctx.params["jobId"]!) })),
    },
    {
      method: "POST",
      path: "/api/v1/admin/ingestion/jobs/{jobId}/cancel",
      access: "admin",
      operationId: "cancelIngestionJob",
      handler: wrap((ctx) => ({ status: 200, json: shown(ctx, ingestion.cancel(ctx.params["jobId"]!)) })),
    },
    {
      method: "GET",
      path: "/api/v1/admin/ingestion/stale",
      access: "admin",
      operationId: "listStaleIngestion",
      handler: (ctx) => ({
        status: 200,
        json: { items: ingestion.stale().map((s) => ({ ...s, job: s.job && shown(ctx, s.job) })) },
      }),
    },
    {
      method: "PUT",
      path: "/api/v1/admin/books/{ingestBookId}/ingestion",
      access: "admin",
      operationId: "setBookIngestion",
      handler: async (ctx) => {
        const id = book(ctx);
        const b = await object(ctx);
        const t = b["autoTier"];
        if (t !== null && !(typeof t === "string" && (tiers as string[]).includes(t)))
          throw problems.validation([{ path: "autoTier", code: "invalid" }]);
        ingestion.setAutoTier(id, t as Tier | null);
        return { status: 200, json: { bookId: id, autoTier: ingestion.autoTier(id), override: t } };
      },
    },
    {
      method: "POST",
      path: "/api/v1/admin/books/{ingestBookId}/ingestion/{facet}/plan",
      access: "admin",
      operationId: "planBookFacet",
      handler: wrap(async (ctx) => {
        const id = book(ctx);
        const f = facet(ctx);
        const b = await object(ctx);
        const approve = b["approve"];
        if (approve !== undefined && typeof approve !== "boolean")
          throw problems.validation([{ path: "approve", code: "invalid" }]);
        const ceiling = b["ceiling"];
        if (ceiling !== undefined && (typeof ceiling !== "number" || !(ceiling >= 0)))
          throw problems.validation([{ path: "ceiling", code: "invalid" }]);
        const job = ingestion.schedule(id, f, {
          by: me(ctx).userId,
          approve: approve === true,
          ...(ceiling !== undefined ? { ceiling: ceiling as number } : {}),
        });
        if (!job)
          throw new ProblemError(
            409,
            "ingestion.no-binding",
            "No provider for this run",
            ingestion.facetStatus(id, f).reason ?? undefined,
          );
        return { status: 200, json: job };
      }),
    },
    {
      method: "GET",
      path: "/api/v1/admin/books/{ingestBookId}/registry/{facet}",
      access: "admin",
      operationId: "getBookRegistry",
      handler: (ctx) => {
        const id = book(ctx);
        const f = facet(ctx);
        spoilersRevealed(ctx);
        return { status: 200, json: ingestion.registry(id, f) };
      },
    },
    {
      method: "POST",
      path: "/api/v1/admin/books/{ingestBookId}/registry/{facet}/decisions",
      access: "admin",
      operationId: "addRegistryDecision",
      handler: async (ctx) => {
        const id = book(ctx);
        const f = facet(ctx);
        const b = await object(ctx);
        const kind = b["kind"];
        const subject = b["subject"];
        if (kind !== "merge" && kind !== "separate") throw problems.validation([{ path: "kind", code: "invalid" }]);
        const s = (subject ?? {}) as Record<string, unknown>;
        const ok =
          typeof subject === "object" &&
          subject !== null &&
          Object.values(s).every((v) => typeof v === "string" && v.length > 0 && v.length <= 300) &&
          (kind === "merge"
            ? (typeof s["from"] === "string" && typeof s["into"] === "string") ||
              (typeof s["name"] === "string" && typeof s["kind"] === "string" && typeof s["into"] === "string")
            : typeof s["name"] === "string" && typeof s["kind"] === "string");
        if (!ok) throw problems.validation([{ path: "subject", code: "invalid" }]);
        const decisionId = ingestion.decide(id, f, kind, s as Record<string, string>, me(ctx).userId);
        return { status: 201, json: { id: decisionId } };
      },
    },
    {
      method: "DELETE",
      path: "/api/v1/admin/books/{ingestBookId}/registry/{facet}/decisions/{decisionId}",
      access: "admin",
      operationId: "revertRegistryDecision",
      handler: (ctx) => {
        if (!ingestion.revert(book(ctx), facet(ctx), ctx.params["decisionId"]!, me(ctx).userId))
          throw problems.notFound();
        return { status: 204 };
      },
    },
  ];
}
