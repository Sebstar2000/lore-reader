// SPDX-License-Identifier: AGPL-3.0-only
// Public-domain importer routes (LIB §4.9, §6.6; SRV-45; WEB-17): admins enable sources, refresh their
// catalogues and allow automatic confirmation; users search an enabled source's catalogue and start fetch
// jobs, which become ordinary imports with the same preflight.
import type { DatabaseSync } from "node:sqlite";
import type { Accounts } from "../accounts/service.ts";
import { transaction } from "../db/database.ts";
import { parsePageRequest } from "../http/pagination.ts";
import { ProblemError, problems } from "../http/problem.ts";
import type { RequestContext, RouteDef } from "../http/router.ts";
import type { ImporterService } from "../importers/service.ts";
import type { Settings } from "../settings.ts";
import { me } from "./accounts.ts";

async function object(ctx: RequestContext): Promise<Record<string, unknown>> {
  const body = await ctx.body();
  if (body === undefined) return {};
  if (typeof body !== "object" || body === null || Array.isArray(body))
    throw problems.validation([], "The body must be a JSON object.");
  return body as Record<string, unknown>;
}

function only(b: Record<string, unknown>, allowed: string[]): void {
  for (const k of Object.keys(b)) if (!allowed.includes(k)) throw problems.validation([{ path: k, code: "unknown" }]);
}

const isOffset = (v: unknown): v is { o: number } =>
  typeof v === "object" && v !== null && Number.isSafeInteger((v as { o?: unknown }).o) && (v as { o: number }).o >= 0;

export function importerRoutes(d: {
  db: DatabaseSync;
  importers: ImporterService;
  settings: Settings;
  accounts: Accounts;
}): RouteDef[] {
  const { importers } = d;
  const adminView = (): Record<string, unknown> => ({
    autoConfirm: d.settings.get("importers.autoConfirm"),
    items: importers.list(),
  });
  return [
    {
      method: "GET",
      path: "/api/v1/importers",
      access: "user",
      operationId: "listImporters",
      handler: () => ({
        status: 200,
        json: {
          items: importers
            .list()
            .filter((s) => s.enabled)
            .map((s) => ({
              id: s.id,
              displayName: s.displayName,
              rightsNote: s.rightsNote,
              terms: s.terms,
              catalog: { entries: s.catalog.entries, refreshedAt: s.catalog.refreshedAt },
            })),
        },
      }),
    },
    {
      method: "GET",
      path: "/api/v1/importers/{source}/catalog",
      access: "user",
      operationId: "searchImporterCatalog",
      handler: async (ctx) => {
        const q = ctx.url.searchParams.get("q") ?? "";
        if (q.length > 200) throw problems.validation([{ path: "q", code: "invalid" }]);
        const page = parsePageRequest(ctx.url.searchParams, isOffset);
        return { status: 200, json: await importers.search(ctx.params["source"]!, me(ctx).userId, q, page) };
      },
    },
    {
      method: "POST",
      path: "/api/v1/importers/{source}/jobs",
      access: "user",
      operationId: "startImporterJob",
      handler: async (ctx) => {
        const p = me(ctx);
        const b = await object(ctx);
        only(b, ["sourceBookId", "visibility"]);
        if (typeof b["sourceBookId"] !== "string" || !b["sourceBookId"])
          throw problems.validation([{ path: "sourceBookId", code: "invalid" }]);
        const visibility = b["visibility"] ?? "library";
        if (visibility !== "library" && visibility !== "private")
          throw problems.validation([{ path: "visibility", code: "invalid" }]);
        if (visibility === "library" && p.role !== "admin" && !d.settings.get("library.membersMayAdd"))
          throw new ProblemError(
            403,
            "import.library-admins-only",
            "Only admins add books to the library here",
            "Add it as a private book instead; an admin can move it to the library.",
          );
        const job = await importers.startJob({
          source: ctx.params["source"]!,
          sourceBookId: b["sourceBookId"],
          userId: p.userId,
          role: p.role,
          visibility,
        });
        return { status: 202, json: job };
      },
    },
    {
      method: "GET",
      path: "/api/v1/importer-jobs/{jobId}",
      access: "user",
      operationId: "getImporterJob",
      handler: (ctx) => ({ status: 200, json: importers.job(ctx.params["jobId"]!, me(ctx).userId) }),
    },
    {
      method: "GET",
      path: "/api/v1/admin/importers",
      access: "admin",
      operationId: "listImportersAdmin",
      handler: () => ({ status: 200, json: adminView() }),
    },
    {
      method: "PUT",
      path: "/api/v1/admin/importers",
      access: "admin",
      operationId: "updateImporterSettings",
      handler: async (ctx) => {
        const b = await object(ctx);
        only(b, ["autoConfirm"]);
        if (b["autoConfirm"] !== undefined && typeof b["autoConfirm"] !== "boolean")
          throw problems.validation([{ path: "autoConfirm", code: "invalid" }]);
        const by = me(ctx).userId;
        const before = adminView();
        transaction(d.db, () => {
          if (typeof b["autoConfirm"] === "boolean") d.settings.set("importers.autoConfirm", b["autoConfirm"], by);
          d.accounts.audit(
            by,
            "settings.importers",
            [],
            { autoConfirm: before["autoConfirm"] },
            {
              autoConfirm: d.settings.get("importers.autoConfirm"),
            },
          );
        });
        return { status: 200, json: adminView() };
      },
    },
    {
      method: "PUT",
      path: "/api/v1/admin/importers/{source}",
      access: "admin",
      operationId: "updateImporter",
      handler: async (ctx) => {
        const b = await object(ctx);
        only(b, ["enabled"]);
        if (typeof b["enabled"] !== "boolean") throw problems.validation([{ path: "enabled", code: "invalid" }]);
        const source = ctx.params["source"]!;
        const by = me(ctx).userId;
        const before = importers.get(source).enabled;
        transaction(d.db, () => {
          importers.setEnabled(source, b["enabled"] as boolean, by);
          d.accounts.audit(by, "settings.importers", [], { [source]: before }, { [source]: b["enabled"] });
        });
        return { status: 200, json: importers.get(source) };
      },
    },
    {
      method: "POST",
      path: "/api/v1/admin/importers/{source}/refresh",
      access: "admin",
      operationId: "refreshImporterCatalog",
      handler: (ctx) => ({ status: 202, json: importers.refresh(ctx.params["source"]!) }),
    },
  ];
}
