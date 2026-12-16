// SPDX-License-Identifier: AGPL-3.0-only
// Cassettes (AI-26, AI-27): record and replay provider calls. A cassette is a versioned JSON-lines file
// of entries keyed by a hash of the normalised request (stored as `request`, a name secret scanners
// do not mistake for a credential) (adapter, model, settings, parts, schema, texts).
// Streams are recorded as their event sequence and replayed as a stream. Replay never touches the
// network: it never calls the wrapped adapter, and a miss fails with ReplayMiss. Entries never hold the
// key, the base URL or any header (AI-27).
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { AiError, type StreamEvent } from "./types.ts";
import type { Adapter, AdapterTarget, ChatRequest, EmbedRequest, EmbedResult } from "./adapters/adapter.ts";

export type CassetteMode = "off" | "record" | "replay";

const version = 1;

type Entry =
  | { v: 1; request: string; op: "stream"; adapter: string; model: string; events: StreamEvent[] }
  | {
      v: 1;
      request: string;
      op: "embed";
      adapter: string;
      model: string;
      vectors: number[][];
      usage: EmbedResult["usage"];
      resultModel: string;
    }
  | {
      v: 1;
      request: string;
      op: "error";
      adapter: string;
      model: string;
      error: StoredError;
    };

interface StoredError {
  code: AiError["code"];
  message: string;
  transient: boolean;
  retryAfterMs?: number;
  category?: string;
  partial?: string;
}

function revive(e: StoredError): AiError {
  return new AiError(e.code, e.message, {
    transient: e.transient,
    retryAfterMs: e.retryAfterMs,
    category: e.category,
    partial: e.partial,
  });
}

/** The request hash a cassette entry is keyed by (also stored on call records). */
export function requestHash(adapter: string, op: "stream" | "embed", req: ChatRequest | EmbedRequest): string {
  const normal =
    op === "stream"
      ? (() => {
          const r = req as ChatRequest;
          return {
            adapter,
            op,
            model: r.model,
            parts: r.parts.map((p) => [p.kind, p.speaker ?? null, p.text]),
            maxOutputTokens: r.maxOutputTokens,
            settings: Object.fromEntries(
              Object.entries(r.settings)
                .filter(([k]) => k !== "timeoutMs")
                .sort(),
            ),
            schema: r.schema ?? null,
            structuredMode: r.structuredMode ?? null,
            streaming: r.streaming,
          };
        })()
      : (() => {
          const r = req as EmbedRequest;
          return { adapter, op, model: r.model, texts: r.texts, inputType: r.inputType };
        })();
  return createHash("sha256").update(JSON.stringify(normal)).digest("hex");
}

export class Cassette {
  readonly mode: Exclude<CassetteMode, "off">;
  readonly file: string;
  private readonly entries = new Map<string, Entry[]>();
  /** How many times each key has been replayed, so repeated identical calls replay in order. */
  private readonly cursor = new Map<string, number>();

  constructor(file: string, mode: Exclude<CassetteMode, "off">) {
    this.file = file;
    this.mode = mode;
    if (existsSync(file)) {
      for (const line of readFileSync(file, "utf8").split("\n")) {
        if (!line.trim()) continue;
        const e = JSON.parse(line) as Entry;
        if (e.v !== version)
          throw new Error(`cassette ${file} has entries of version ${String(e.v)}; expected ${version}`);
        const list = this.entries.get(e.request) ?? [];
        list.push(e);
        this.entries.set(e.request, list);
      }
    }
  }

  private next(key: string): Entry {
    const list = this.entries.get(key);
    const i = this.cursor.get(key) ?? 0;
    // Identical requests replay in recorded order; one more than was recorded is a miss, so a change
    // that makes extra calls shows up rather than silently reusing an answer.
    const e = list?.[i];
    if (!e)
      throw new AiError(
        "ReplayMiss",
        list
          ? `the cassette has only ${list.length} entries for this request (${key.slice(0, 12)}) in ${path.basename(this.file)}`
          : `no cassette entry for this request (${key.slice(0, 12)}) in ${path.basename(this.file)}`,
        { transient: false },
      );
    this.cursor.set(key, i + 1);
    return e;
  }

  private append(e: Entry): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    appendFileSync(this.file, JSON.stringify(e) + "\n");
    const list = this.entries.get(e.request) ?? [];
    list.push(e);
    this.entries.set(e.request, list);
  }

  /** Wrap an adapter. In replay mode the wrapped adapter is never called. */
  wrap(inner: Adapter): Adapter {
    const mode = this.mode;
    const next = (key: string): Entry => this.next(key);
    const append = (e: Entry): void => this.append(e);
    const recordError = (key: string, model: string, e: unknown): never => {
      if (e instanceof AiError && mode === "record" && e.code !== "ReplayMiss") {
        append({
          v: 1,
          request: key,
          op: "error",
          adapter: inner.id,
          model,
          error: {
            code: e.code,
            message: e.message,
            transient: e.transient,
            ...(e.retryAfterMs !== undefined ? { retryAfterMs: e.retryAfterMs } : {}),
            ...(e.category !== undefined ? { category: e.category } : {}),
            ...(e.partial !== undefined ? { partial: e.partial } : {}),
          },
        });
      }
      throw e;
    };
    return {
      id: inner.id,
      async *stream(t: AdapterTarget, req: ChatRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
        const key = requestHash(inner.id, "stream", req);
        if (mode === "replay") {
          const e = next(key);
          if (e.op === "error") throw revive(e.error);
          if (e.op !== "stream")
            throw new AiError("ReplayMiss", "the cassette entry is not a stream", { transient: false });
          for (const ev of e.events) {
            if (signal.aborted) return;
            yield ev;
          }
          return;
        }
        const events: StreamEvent[] = [];
        try {
          for await (const ev of inner.stream(t, req, signal)) {
            events.push(ev);
            yield ev;
          }
        } catch (e) {
          recordError(key, req.model, e);
        }
        append({ v: 1, request: key, op: "stream", adapter: inner.id, model: req.model, events });
      },
      async embed(t: AdapterTarget, req: EmbedRequest, signal: AbortSignal): Promise<EmbedResult> {
        const key = requestHash(inner.id, "embed", req);
        if (mode === "replay") {
          const e = next(key);
          if (e.op === "error") throw revive(e.error);
          if (e.op !== "embed")
            throw new AiError("ReplayMiss", "the cassette entry is not an embedding", { transient: false });
          return { vectors: e.vectors.map((v) => Float32Array.from(v)), usage: e.usage, model: e.resultModel };
        }
        try {
          const r = await inner.embed(t, req, signal);
          append({
            v: 1,
            request: key,
            op: "embed",
            adapter: inner.id,
            model: req.model,
            vectors: r.vectors.map((v) => Array.from(v)),
            usage: r.usage,
            resultModel: r.model,
          });
          return r;
        } catch (e) {
          return recordError(key, req.model, e);
        }
      },
    };
  }
}
