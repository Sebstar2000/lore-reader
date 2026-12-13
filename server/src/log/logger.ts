// SPDX-License-Identifier: AGPL-3.0-only
// Structured JSON-line logs on stdout (SRV-66). Logs carry ids, sizes and codes, never secrets, tokens,
// passwords, book text, conversation text or notes (SRV-I7): fields whose names suggest a secret are
// redacted, and callers pass ids rather than content.
import type { Clock } from "../determinism.ts";

export type Level = "debug" | "info" | "warn" | "error";
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export type Fields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: Fields): void;
  info(msg: string, fields?: Fields): void;
  warn(msg: string, fields?: Fields): void;
  error(msg: string, fields?: Fields): void;
  /** A logger that adds `fields` to every line. */
  child(fields: Fields): Logger;
}

/** Receives warnings and errors, for the diagnostics error store (SRV-67). */
export type ProblemSink = (level: "warn" | "error", msg: string, fields: Fields) => void;

const secretName = /token|password|passphrase|secret|authorization|cookie|apikey|api_key|instancekey|credential/i;

/**
 * An error as logs show it: its name and stack frames, never its message, which may quote data (a SQL
 * error can echo a value; a provider error can echo a prompt). Code that logs an error adds its own
 * fixed message and a code.
 */
export function errorShape(e: Error): { name: string; frames: string[] } {
  const frames = (e.stack ?? "")
    .split("\n")
    .filter((l) => /^\s+at /.test(l))
    .map((l) => l.trim())
    .slice(0, 15);
  return { name: e.name, frames };
}

export function redact(fields: Fields): Fields {
  const out: Fields = {};
  for (const [k, v] of Object.entries(fields)) {
    if (secretName.test(k)) out[k] = "[redacted]";
    else if (v instanceof Error) out[k] = errorShape(v);
    else if (v && typeof v === "object" && !Array.isArray(v)) out[k] = redact(v as Fields);
    else out[k] = v;
  }
  return out;
}

export function createLogger(opts: {
  level: Level;
  clock: Clock;
  write?: (line: string) => void;
  sink?: () => ProblemSink | undefined;
  base?: Fields;
}): Logger {
  const write = opts.write ?? ((line: string) => process.stdout.write(line + "\n"));
  const base = opts.base ?? {};
  const emit = (level: Level, msg: string, fields: Fields = {}): void => {
    const all = redact({ ...base, ...fields });
    if (order[level] >= order[opts.level]) {
      write(JSON.stringify({ time: opts.clock.now().toISOString(), level, msg, ...all }));
    }
    if (level === "warn" || level === "error") {
      try {
        opts.sink?.()?.(level, msg, all);
      } catch {
        // The error store must never break logging.
      }
    }
  };
  return {
    debug: (m, f) => emit("debug", m, f),
    info: (m, f) => emit("info", m, f),
    warn: (m, f) => emit("warn", m, f),
    error: (m, f) => emit("error", m, f),
    child: (fields) => createLogger({ ...opts, base: { ...base, ...fields } }),
  };
}
