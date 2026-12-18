// SPDX-License-Identifier: AGPL-3.0-only
// Health, instance info, diagnostics and backup routes (SRV-4, SRV-48, SRV-58, SRV-68, SRV-69).
import type { Config } from "../config/load.ts";
import { derive } from "../config/validate.ts";
import { diagnosticsReport, type HealthRegistry } from "../diagnostics/diagnostics.ts";
import { backupSortKey, type BackupManifest } from "../backups/service.ts";
import type { Clock } from "../determinism.ts";
import type { IdempotencyStore } from "../http/idempotency.ts";
import { pageOf, parsePageRequest } from "../http/pagination.ts";
import { ProblemError, problems } from "../http/problem.ts";
import type { RouteDef } from "../http/router.ts";
import type { Instance } from "../instance.ts";
import { apiVersions, minimumClientVersion, serverVersion } from "../version.ts";

export interface SystemDeps {
  instance: Instance;
  config: Config;
  clock: Clock;
  health: HealthRegistry;
  idempotency: IdempotencyStore;
  startedAt: Date;
  warnings: string[];
  /** Whether a chat model is bound and usable now. */
  chatAvailable: () => boolean;
}

/** What an admin sees of a backup. Paths stay on the server: backups are never downloadable (SRV-52). */
function backupView(m: BackupManifest): Record<string, unknown> {
  return {
    id: m.id,
    kind: m.kind,
    reason: m.reason,
    startedAt: m.startedAt,
    finishedAt: m.finishedAt,
    appVersion: m.appVersion,
    schemaVersion: m.schemaVersion,
    pinned: m.pinned,
    sizeBytes: m.files.reduce((n, f) => n + f.size, 0),
  };
}

export function systemRoutes(d: SystemDeps): RouteDef[] {
  return [
    {
      method: "GET",
      path: "/healthz",
      access: "public",
      operationId: "health",
      beforeSetup: true,
      handler: () => {
        // 200 only while serving and the database answers; no other detail (SRV-4).
        try {
          d.instance.db.prepare("SELECT 1").get();
        } catch {
          return { status: 503, text: "unavailable" };
        }
        if (!d.instance.db.isOpen) return { status: 503, text: "unavailable" };
        return { status: 200, text: "ok" };
      },
    },
    {
      method: "GET",
      path: "/api/v1/meta",
      access: "public",
      operationId: "getMeta",
      // Setup pages show the instance name and the source link too.
      beforeSetup: true,
      handler: () => ({
        status: 200,
        json: {
          instanceId: d.instance.instanceId,
          displayName: d.instance.settings.get("instance.displayName"),
          serverVersion,
          apiVersions: { min: apiVersions.min, max: apiVersions.max },
          minimumClientVersion,
          // Passkeys join at M28.
          signInMethods: ["password"],
          aiConversationConfigured: d.chatAvailable(),
          webSignInUrl: `${derive(d.config).publicOrigin}/sign-in`,
          sourceCodeUrl: sourceCodeUrl(d.config),
        },
      }),
    },
    {
      method: "GET",
      path: "/api/v1/admin/diagnostics",
      access: "admin",
      operationId: "getDiagnostics",
      handler: async () => ({
        status: 200,
        json: await diagnosticsReport({
          instance: d.instance,
          health: d.health,
          startedAt: d.startedAt,
          now: d.clock.now(),
          warnings: d.warnings,
        }),
      }),
    },
    {
      method: "GET",
      path: "/api/v1/admin/diagnostics/bundle",
      access: "admin",
      operationId: "getDiagnosticsBundle",
      handler: async () => {
        const report = await diagnosticsReport({
          instance: d.instance,
          health: d.health,
          startedAt: d.startedAt,
          now: d.clock.now(),
          warnings: d.warnings,
        });
        const stamp = d.clock
          .now()
          .toISOString()
          .replace(/[-:]/g, "")
          .replace(/\.\d+Z$/, "Z");
        return {
          status: 200,
          json: { format: "lore-diagnostics", formatVersion: "1.0.0", createdAt: d.clock.now().toISOString(), report },
          headers: { "content-disposition": `attachment; filename="lore-diagnostics-${stamp}.json"` },
        };
      },
    },
    {
      method: "GET",
      path: "/api/v1/admin/backups",
      access: "admin",
      operationId: "listBackups",
      handler: async (ctx) => {
        const req = parsePageRequest(ctx.url.searchParams, (v): v is string => typeof v === "string");
        const page = pageOf(await d.instance.backups.list(), req, backupSortKey);
        return { status: 200, json: { items: page.items.map(backupView), nextCursor: page.nextCursor } };
      },
    },
    {
      method: "POST",
      path: "/api/v1/admin/backups",
      access: "admin",
      operationId: "createBackup",
      handler: (ctx) =>
        d.idempotency.run(ctx, async () => {
          const body = (await ctx.body()) as { reason?: unknown } | undefined;
          const reason = body?.reason ?? "on demand";
          if (typeof reason !== "string" || reason.length > 200) {
            throw problems.validation([{ path: "reason", code: "invalid" }]);
          }
          const id = await d.instance.backups.backupNow("manual", reason);
          const m = (await d.instance.backups.get(id))!;
          return { status: 201, json: backupView(m) };
        }),
    },
    {
      method: "PUT",
      path: "/api/v1/admin/backups/{backupId}/pin",
      access: "admin",
      operationId: "pinBackup",
      handler: async (ctx) => {
        const body = (await ctx.body()) as { pinned?: unknown } | undefined;
        if (typeof body?.pinned !== "boolean") throw problems.validation([{ path: "pinned", code: "required" }]);
        const m = await d.instance.backups.pin(ctx.params["backupId"]!, body.pinned);
        if (!m) throw new ProblemError(404, "backup.not-found", "Backup not found");
        return { status: 200, json: backupView(m) };
      },
    },
  ];
}

/**
 * The link to the exact source this instance runs (WEB-4, AGPL-3.0 section 13). A `{revision}` placeholder
 * in the URL takes the revision; known forges get `/tree/<revision>`. A revision is never dropped silently:
 * on an unknown host without the placeholder, it is appended as a `#revision` fragment.
 */
export function sourceCodeUrl(config: Config): string {
  const base = config.source.url.replace(/\/+$/, "");
  const rev = config.source.revision;
  if (base.includes("{revision}")) return base.replace("{revision}", encodeURIComponent(rev ?? "HEAD"));
  if (!rev) return base;
  const r = encodeURIComponent(rev);
  return /^https:\/\/(github\.com|gitlab\.com|codeberg\.org)\//.test(base) ? `${base}/tree/${r}` : `${base}#${r}`;
}
