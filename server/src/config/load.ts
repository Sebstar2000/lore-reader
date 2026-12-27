// SPDX-License-Identifier: AGPL-3.0-only
// Instance config: defaults, then /data/config/lore.toml, then LORE_ environment variables (SRV-10).
// This module is the only place in the server that reads process.env (SRV-12).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import { configSchema, envName, type FieldSpec } from "./schema.ts";

export interface Config {
  publicUrl: string;
  allowInsecureHttp: boolean;
  server: {
    host: string;
    port: number;
    trustedProxies: string[];
    maxBodyBytes: number;
    shutdownGraceSeconds: number;
  };
  paths: {
    data: string;
    backups: string;
    instanceKeyFile: string;
    /** Derived: `<data>/config`. */
    configDir: string;
    /** Derived: `<data>/config/lore.toml`. */
    configFile: string;
    /** Derived: `<data>/lore.db`. */
    database: string;
  };
  log: { level: "debug" | "info" | "warn" | "error" };
  rateLimit: { perAddressPerMinute: number; perUserPerMinute: number };
  oidc: { redirectUri: string | undefined };
  source: { url: string; revision: string | undefined };
  setupToken: string | undefined;
  sessions: { cookieIdleDays: number; cookieMaxDays: number; deviceIdleDays: number; deviceMaxDays: number };
  dev: { agentLogin: boolean; agentToken: string | undefined };
  library: {
    maxUploadBytes: number;
    maxUnpackedBytes: number;
    maxArchiveEntries: number;
    maxCompressionRatio: number;
    maxImagePixels: number;
    conversionTimeoutSeconds: number;
    importExpiryDays: number;
  };
  sync: { tombstoneRetentionDays: number; frontierToleranceChars: number };
  activity: { retentionDays: number };
  context: { traceRetentionDays: number; traceFullText: boolean };
  conversation: {
    turnsPerMinute: number;
    turnsPerHour: number;
    maxInputChars: number;
    wholeText: number;
    maxParticipants: number;
  };
  importers: { gutenbergCatalogUrl: string; gutenbergMirrorUrl: string };
  ai: { modelsDir: string | undefined; embedThreads: number; callRecordRetentionDays: number };
  ingestion: {
    autoTier: "readable" | "searchable" | "full";
    leaseSeconds: number;
    maxStepAttempts: number;
    /** Money in the budget currency (the setting is in cents). */
    autoApproveMax: number;
    runner: boolean;
    supersededRetentionDays: number;
  };
  /** Derived: NODE_ENV is `production` (the image sets it). The dev-agent sign-in never works then (SRV-28). */
  production: boolean;
}

/** One boot problem, naming the config key and its environment variable (SRV-13). */
export interface ConfigProblem {
  key: string;
  env: string;
  message: string;
}

export function formatProblem(p: ConfigProblem): string {
  return `config error: ${p.key} (${p.env}): ${p.message}`;
}

export interface LoadResult {
  config: Config | undefined;
  problems: ConfigProblem[];
  /** Which source set each key: default, file or environment. */
  sources: Record<string, "default" | "file" | "env" | "unset">;
}

export type Env = Record<string, string | undefined>;

/** The process environment. Only this module touches process.env. */
export function processEnv(): Env {
  return process.env;
}

/** Where the config file lives: `<data>/config/lore.toml`, with the data directory from the environment or `/data`. */
export function configFilePath(env: Env): string {
  const data = env[envName("paths.data")] ?? "/data";
  return path.join(data, "config", "lore.toml");
}

export function loadConfig(env: Env, opts: { file?: string } = {}): LoadResult {
  const problems: ConfigProblem[] = [];
  const sources: LoadResult["sources"] = {};
  const values = new Map<string, unknown>();

  // 1. File.
  const file = opts.file ?? configFilePath(env);
  let fileValues: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      fileValues = flatten(parseToml(readFileSync(file, "utf8")) as Record<string, unknown>);
    } catch (e) {
      problems.push({ key: "(file)", env: file, message: `cannot parse TOML: ${(e as Error).message.split("\n")[0]}` });
    }
  }
  const known = new Set<string>(configSchema.map((f) => f.key));
  for (const key of Object.keys(fileValues)) {
    if (!known.has(key)) problems.push({ key, env: envName(key), message: `unknown option in ${file}` });
  }

  // 2. Unknown LORE_ variables are mistakes too.
  const declared = new Set<string>();
  for (const f of configSchema as readonly FieldSpec[]) {
    declared.add(envName(f.key));
    if (f.secret) declared.add(envName(f.key) + "_FILE");
  }
  for (const name of Object.keys(env)) {
    if (name.startsWith("LORE_") && !declared.has(name)) {
      problems.push({ key: "(environment)", env: name, message: "unknown environment variable" });
    }
  }

  // 3. Resolve each field: default, then file, then environment.
  for (const f of configSchema as readonly FieldSpec[]) {
    const name = envName(f.key);
    let raw: unknown = f.default;
    sources[f.key] = f.default === undefined ? "unset" : "default";
    if (f.key in fileValues) {
      raw = fileValues[f.key];
      sources[f.key] = "file";
    }
    let fromEnv = env[name];
    if (f.secret && fromEnv === undefined && env[name + "_FILE"] !== undefined) {
      try {
        fromEnv = readFileSync(env[name + "_FILE"]!, "utf8").trim();
      } catch {
        problems.push({ key: f.key, env: name + "_FILE", message: "cannot read the file it names" });
      }
    }
    // An empty variable counts as unset: images and compose files often pass empty values through.
    if (fromEnv !== undefined && fromEnv !== "") {
      raw = fromEnv;
      sources[f.key] = "env";
    }
    const coerced = coerce(f, raw, sources[f.key] === "env");
    if (typeof coerced === "object" && coerced !== null && "error" in coerced) {
      problems.push({ key: f.key, env: name, message: coerced.error });
      continue;
    }
    if (coerced === undefined && f.required) {
      problems.push({ key: f.key, env: name, message: "is required" });
      continue;
    }
    values.set(f.key, coerced);
  }

  if (problems.length > 0) return { config: undefined, problems, sources };

  const get = <T>(key: string): T => values.get(key) as T;
  const data = path.resolve(get<string>("paths.data"));
  const configDir = path.join(data, "config");
  const config: Config = {
    publicUrl: get("publicUrl"),
    allowInsecureHttp: get("allowInsecureHttp"),
    server: {
      host: get("server.host"),
      port: get("server.port"),
      trustedProxies: get("server.trustedProxies"),
      maxBodyBytes: get("server.maxBodyBytes"),
      shutdownGraceSeconds: get("server.shutdownGraceSeconds"),
    },
    paths: {
      data,
      backups: path.resolve(get<string | undefined>("paths.backups") ?? path.join(data, "backups")),
      instanceKeyFile: path.resolve(
        get<string | undefined>("paths.instanceKeyFile") ?? path.join(configDir, "instance.key"),
      ),
      configDir,
      configFile: file,
      database: path.join(data, "lore.db"),
    },
    log: { level: get("log.level") },
    rateLimit: {
      perAddressPerMinute: get("rateLimit.perAddressPerMinute"),
      perUserPerMinute: get("rateLimit.perUserPerMinute"),
    },
    oidc: { redirectUri: get("oidc.redirectUri") },
    source: { url: get("source.url"), revision: get("source.revision") },
    setupToken: get("setupToken"),
    sessions: {
      cookieIdleDays: get("sessions.cookieIdleDays"),
      cookieMaxDays: get("sessions.cookieMaxDays"),
      deviceIdleDays: get("sessions.deviceIdleDays"),
      deviceMaxDays: get("sessions.deviceMaxDays"),
    },
    dev: { agentLogin: get("dev.agentLogin"), agentToken: get("dev.agentToken") },
    library: {
      maxUploadBytes: get("library.maxUploadBytes"),
      maxUnpackedBytes: get("library.maxUnpackedBytes"),
      maxArchiveEntries: get("library.maxArchiveEntries"),
      maxCompressionRatio: get("library.maxCompressionRatio"),
      maxImagePixels: get("library.maxImagePixels"),
      conversionTimeoutSeconds: get("library.conversionTimeoutSeconds"),
      importExpiryDays: get("library.importExpiryDays"),
    },
    sync: {
      tombstoneRetentionDays: get("sync.tombstoneRetentionDays"),
      frontierToleranceChars: get("sync.frontierToleranceChars"),
    },
    activity: { retentionDays: get("activity.retentionDays") },
    context: {
      traceRetentionDays: get("context.traceRetentionDays"),
      traceFullText: get("context.traceFullText"),
    },
    conversation: {
      turnsPerMinute: get("conversation.turnsPerMinute"),
      turnsPerHour: get("conversation.turnsPerHour"),
      maxInputChars: get("conversation.maxInputChars"),
      wholeText: get("conversation.wholeText"),
      maxParticipants: get("conversation.maxParticipants"),
    },
    importers: {
      gutenbergCatalogUrl: get("importers.gutenbergCatalogUrl"),
      gutenbergMirrorUrl: get("importers.gutenbergMirrorUrl"),
    },
    ai: {
      modelsDir: get("ai.modelsDir"),
      embedThreads: get("ai.embedThreads"),
      callRecordRetentionDays: get("ai.callRecordRetentionDays"),
    },
    ingestion: {
      autoTier: get("ingestion.autoTier"),
      leaseSeconds: get("ingestion.leaseSeconds"),
      maxStepAttempts: get("ingestion.maxStepAttempts"),
      autoApproveMax: get<number>("ingestion.autoApproveMaxCents") / 100,
      runner: get("ingestion.runner"),
      supersededRetentionDays: get("ingestion.supersededRetentionDays"),
    },
    production: env["NODE_ENV"] === "production",
  };
  return { config, problems, sources };
}

type Coerced = string | number | boolean | string[] | undefined | { error: string };

function coerce(f: FieldSpec, raw: unknown, fromEnv: boolean): Coerced {
  if (raw === undefined) return undefined;
  switch (f.type) {
    case "string": {
      if (typeof raw !== "string") return { error: "must be a string" };
      if (f.oneOf && !f.oneOf.includes(raw)) return { error: `must be one of ${f.oneOf.join(", ")}` };
      return raw;
    }
    case "integer": {
      const n = fromEnv && typeof raw === "string" && /^-?\d+$/.test(raw.trim()) ? Number(raw) : raw;
      if (typeof n !== "number" || !Number.isInteger(n)) return { error: "must be a whole number" };
      if (f.min !== undefined && n < f.min) return { error: `must be at least ${f.min}` };
      if (f.max !== undefined && n > f.max) return { error: `must be at most ${f.max}` };
      return n;
    }
    case "boolean": {
      if (typeof raw === "boolean") return raw;
      if (fromEnv && typeof raw === "string") {
        if (["true", "1", "yes"].includes(raw.toLowerCase())) return true;
        if (["false", "0", "no", ""].includes(raw.toLowerCase())) return false;
      }
      return { error: "must be true or false" };
    }
    case "string[]": {
      if (fromEnv && typeof raw === "string")
        return raw
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
      if (Array.isArray(raw) && raw.every((x) => typeof x === "string")) return raw as string[];
      return { error: "must be a list of strings (comma-separated in the environment)" };
    }
  }
}

function flatten(obj: Record<string, unknown>, prefix = ""): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) {
      Object.assign(out, flatten(v as Record<string, unknown>, key));
    } else {
      out[key] = v;
    }
  }
  return out;
}

/** A summary of the config for logs and diagnostics, with secrets redacted (SRV-14, SRV-I7). */
export function redactedSummary(config: Config): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const flat = flatten(config as unknown as Record<string, unknown>);
  const secrets = new Set((configSchema as readonly FieldSpec[]).filter((f) => f.secret).map((f) => f.key));
  for (const [k, v] of Object.entries(flat)) {
    if (v === undefined) continue;
    out[k] = secrets.has(k) ? "[set]" : v;
  }
  return out;
}
