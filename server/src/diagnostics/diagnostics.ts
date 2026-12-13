// SPDX-License-Identifier: AGPL-3.0-only
// The health check registry and the admin diagnostics report (SRV-68, SRV-69). Areas add rows through
// the registry (job queue, workers and providers arrive with their milestones). Nothing here carries
// secrets, book text or user content (SRV-I7).
import { existsSync, readdirSync, statSync, statfsSync } from "node:fs";
import path from "node:path";
import { redactedSummary } from "../config/load.ts";
import type { Instance } from "../instance.ts";
import { serverVersion } from "../version.ts";

export interface HealthResult {
  status: "ok" | "warn" | "fail";
  detail?: string;
}

export class HealthRegistry {
  private readonly checks = new Map<string, () => HealthResult | Promise<HealthResult>>();

  register(name: string, check: () => HealthResult | Promise<HealthResult>): void {
    if (this.checks.has(name)) throw new Error(`health check ${name} is registered twice`);
    this.checks.set(name, check);
  }

  async run(): Promise<Record<string, HealthResult>> {
    const out: Record<string, HealthResult> = {};
    for (const [name, check] of this.checks) {
      try {
        out[name] = await check();
      } catch (e) {
        out[name] = { status: "fail", detail: (e as Error).name };
      }
    }
    return out;
  }
}

function dirSize(dir: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const d = stack.pop()!;
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) stack.push(p);
      else if (entry.isFile()) total += statSync(p).size;
    }
  }
  return total;
}

function sizeOf(file: string): number {
  return existsSync(file) ? statSync(file).size : 0;
}

export interface DiagnosticsDeps {
  instance: Instance;
  health: HealthRegistry;
  startedAt: Date;
  now: Date;
  warnings: string[];
}

export async function diagnosticsReport(d: DiagnosticsDeps): Promise<Record<string, unknown>> {
  const { instance } = d;
  const { config } = instance;
  const backups = await instance.backups.list();
  const disk = (dir: string): { usedBytes: number; freeBytes: number | null } => {
    let free: number | null = null;
    try {
      const s = statfsSync(dir);
      free = s.bavail * s.bsize;
    } catch {
      // Unknown.
    }
    return { usedBytes: dirSize(dir), freeBytes: free };
  };
  return {
    version: serverVersion,
    instanceId: instance.instanceId,
    uptimeSeconds: Math.round((d.now.getTime() - d.startedAt.getTime()) / 1000),
    schemaVersion: instance.schemaVersion,
    bootWarnings: d.warnings,
    config: redactedSummary(config),
    disk: {
      data: disk(config.paths.data),
      backups: config.paths.backups.startsWith(config.paths.data + path.sep) ? null : disk(config.paths.backups),
    },
    database: { sizeBytes: sizeOf(config.paths.database), walSizeBytes: sizeOf(config.paths.database + "-wal") },
    backups: {
      count: backups.length,
      last: backups[0] ? { id: backups[0].id, kind: backups[0].kind, finishedAt: backups[0].finishedAt } : null,
      next: (await instance.backups.nextScheduled()).toISOString(),
      lastFailure: instance.backups.status.lastFailure,
    },
    checks: await d.health.run(),
    recentErrors: instance.errors.recent(50),
  };
}
