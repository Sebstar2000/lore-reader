// SPDX-License-Identifier: AGPL-3.0-only
// The server process: boot, serve, and shut down gracefully (SRV-1, SRV-5, SRV-14).
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { Config } from "./config/load.ts";
import { redactedSummary } from "./config/load.ts";
import { environmentWarnings } from "./config/validate.ts";
import { checkpoint } from "./db/database.ts";
import type { Migration } from "./db/migrations.ts";
import type { Clock, Ids } from "./determinism.ts";
import { HealthRegistry } from "./diagnostics/diagnostics.ts";
import { trustedProxyList } from "./http/client-ip.ts";
import { IdempotencyStore } from "./http/idempotency.ts";
import { RateLimiter } from "./http/rate-limit.ts";
import { type Principal, type RouteDef, Router } from "./http/router.ts";
import { createHttpServer } from "./http/server.ts";
import { type Instance, openInstance } from "./instance.ts";
import type { Logger, ProblemSink } from "./log/logger.ts";
import { systemRoutes } from "./routes/system.ts";
import { serverVersion } from "./version.ts";

export interface AppOptions {
  config: Config;
  clock: Clock;
  ids: Ids;
  log: Logger;
  attachSink?: (sink: ProblemSink) => void;
  migrations?: readonly Migration[];
  /** Extra routes (tests). */
  extraRoutes?: (deps: { instance: Instance }) => RouteDef[];
  /** Who is calling. Until sign-in exists (M02), nobody is, so every non-public route answers 401. */
  authenticate?: (req: import("node:http").IncomingMessage) => Principal | null | Promise<Principal | null>;
  /** Start the backup scheduler (default true). */
  scheduler?: boolean;
  /** Read /proc/self/mountinfo from here instead (tests). */
  mountinfo?: string;
}

export interface App {
  instance: Instance;
  server: Server;
  router: Router;
  health: HealthRegistry;
  /** The bound port (useful with port 0). */
  port(): number;
  /** Graceful shutdown (SRV-5). Resolves when done; never rejects. */
  stop(reason?: string): Promise<void>;
}

/** Shutdown hooks other areas register: release job leases and similar (SRV-5). */
export type ShutdownHook = () => Promise<void> | void;

export async function startApp(opts: AppOptions): Promise<App> {
  const { config, clock, ids, log } = opts;
  const startedAt = clock.now();
  const instance = await openInstance({
    config,
    clock,
    ids,
    log,
    ...(opts.migrations ? { migrations: opts.migrations } : {}),
    ...(opts.attachSink ? { attachSink: opts.attachSink } : {}),
  });

  const warnings = environmentWarnings(config, opts.mountinfo);
  for (const w of warnings) log.warn(w, { code: "boot.warning" });

  const health = new HealthRegistry();
  health.register("database", () => {
    const row = instance.db.prepare("PRAGMA quick_check").get() as { quick_check: string };
    return row.quick_check === "ok" ? { status: "ok" } : { status: "fail", detail: "quick_check failed" };
  });
  health.register("backups", () => {
    const f = instance.backups.status.lastFailure;
    const s = instance.backups.status.lastSuccess;
    if (f && (!s || f.at > s.at)) return { status: "fail", detail: `last backup failed at ${f.at}` };
    return { status: "ok" };
  });

  const shutdown = new AbortController();
  const idempotency = new IdempotencyStore(instance.db, clock);
  const routes = [
    ...systemRoutes({ instance, config, clock, health, idempotency, startedAt, warnings }),
    ...(opts.extraRoutes?.({ instance }) ?? []),
  ];
  const router = new Router(routes);
  const server = createHttpServer({
    router,
    log,
    clock,
    ids,
    trustedProxies: trustedProxyList(config.server.trustedProxies),
    maxBodyBytes: config.server.maxBodyBytes,
    rateLimiter: new RateLimiter(clock),
    limits: config.rateLimit,
    authenticate: opts.authenticate ?? (() => null),
    shutdown: shutdown.signal,
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.server.port, config.server.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  if (opts.scheduler !== false) instance.backups.startScheduler();

  // Startup summary, secrets redacted (SRV-14).
  log.info("lore started", {
    version: serverVersion,
    schemaVersion: instance.schemaVersion,
    instanceId: instance.instanceId,
    publicUrl: config.publicUrl,
    listening: `${config.server.host}:${(server.address() as AddressInfo).port}`,
    paths: {
      data: config.paths.data,
      backups: config.paths.backups,
      config: config.paths.configFile,
      database: config.paths.database,
    },
    features: { aiConversation: false, signIn: false },
    warnings,
    config: redactedSummary(config),
  });

  let stopping: Promise<void> | undefined;
  const stop = (reason = "stop"): Promise<void> =>
    (stopping ??= (async () => {
      log.info("shutting down", { reason, graceSeconds: config.server.shutdownGraceSeconds });
      shutdown.abort(); // ends SSE streams with a final event, refuses new requests
      instance.backups.stopScheduler();
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeIdleConnections();
      const grace = new Promise<void>((resolve) =>
        setTimeout(() => {
          server.closeAllConnections();
          resolve();
        }, config.server.shutdownGraceSeconds * 1000).unref(),
      );
      await Promise.race([closed, grace]);
      await instance.backups.idle();
      try {
        checkpoint(instance.db);
      } catch (e) {
        log.warn("WAL checkpoint at shutdown failed", { error: (e as Error).message });
      }
      instance.close();
      log.info("stopped", { reason });
    })());

  return { instance, server, router, health, port: () => (server.address() as AddressInfo).port, stop };
}
