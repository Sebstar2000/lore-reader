// SPDX-License-Identifier: AGPL-3.0-only
// The in-process adapter for the bundled embedding model (AI-3, AI-10): bge-small-en-v1.5 run with
// ONNX Runtime's WebAssembly build (onnxruntime-web, MIT), so it needs no native module and installs the
// same on every platform. Vectors use the [CLS] token, L2-normalised, as the model card says. Queries
// get the model's retrieval instruction prefix; documents do not.
//
// The model files are not in the repository: `node tools/models/fetch.ts` installs them, checked
// against the pinned checksums in model.json. Without them the bundled model is unavailable and books
// stay readable (RL1); search reports why.
import { availableParallelism } from "node:os";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { AiError, type StreamEvent } from "../types.ts";
import type { Adapter, EmbedRequest, EmbedResult } from "../adapters/adapter.ts";
import { Worker } from "node:worker_threads";
import type { EmbedJob, EmbedReply, EmbedWorkerData } from "./embed-worker.ts";
import { wordPiece, type WordPiece } from "./wordpiece.ts";
import manifest from "./model.json" with { type: "json" };

export const bundledModel = manifest;

/** The repository's models directory (the image copies it to /app/models). */
export const defaultModelsDir = path.resolve(import.meta.dirname, "../../../../models");

export const queryPrefix = "Represent this sentence for searching relevant passages: ";
/** Texts per message to the worker: cancellation is checked between messages. */
const batchSize = 16;

export function modelDir(modelsDir: string): string {
  return path.join(modelsDir, manifest.name);
}

export function modelInstalled(modelsDir: string): boolean {
  const dir = modelDir(modelsDir);
  return manifest.files.every((f) => existsSync(path.join(dir, f.path)));
}

export interface BundledEmbedder extends Adapter {
  /** Exact token count of a text with the model's tokenizer (without [CLS] and [SEP]). */
  countTokens(text: string): number;
  available(): boolean;
  close(): Promise<void>;
}

export function bundledEmbedder(opts: {
  modelsDir: string;
  threads?: number;
  /** Told once, after the first batch, how many threads ONNX Runtime actually uses. */
  onStarted?: (info: { threads: number; requested: number }) => void;
}): BundledEmbedder {
  const dir = modelDir(opts.modelsDir);
  const threads = opts.threads && opts.threads > 0 ? opts.threads : defaultThreads();
  let tokenizer: WordPiece | undefined;
  let worker: Worker | undefined;
  let nextId = 1;
  let started = false;
  /** Bumped by close(): requests made before it stop at their next batch. */
  let generation = 0;
  const pending = new Map<number, { resolve: (r: EmbedReply) => void; reject: (e: unknown) => void }>();

  const tok = (): WordPiece => {
    if (!tokenizer) {
      if (!modelInstalled(opts.modelsDir)) throw notInstalled();
      const tj = JSON.parse(readFileSync(path.join(dir, "tokenizer.json"), "utf8")) as {
        model: { vocab: Record<string, number> };
      };
      tokenizer = wordPiece(tj.model.vocab);
    }
    return tokenizer;
  };

  const failAll = (e: unknown): void => {
    for (const p of pending.values()) p.reject(e);
    pending.clear();
  };

  // The model runs in a worker thread, so inference never blocks the server's event loop. The worker
  // starts on first use and is unref'd while idle, so it never keeps a process alive on its own.
  const spawn = (): Worker => {
    if (worker) return worker;
    if (!modelInstalled(opts.modelsDir)) throw notInstalled();
    const w = new Worker(new URL("./embed-worker.ts", import.meta.url), {
      workerData: { loreEmbed: true, dir, threads } satisfies EmbedWorkerData,
    });
    w.unref();
    w.on("message", (m: EmbedReply) => {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (pending.size === 0) w.unref();
      p.resolve(m);
    });
    // A worker that dies fails what it was running; one replaced by close() already did.
    w.on("error", (e: Error) => {
      if (worker !== w) return;
      worker = undefined;
      failAll(new AiError("Unavailable", `the bundled embedding model failed: ${e.message}`));
    });
    w.on("exit", () => {
      if (worker !== w) return;
      worker = undefined;
      failAll(new AiError("Unavailable", "the bundled embedding model stopped"));
    });
    worker = w;
    return w;
  };

  const runBatch = (texts: string[]): Promise<{ vectors: Float32Array[]; tokens: number }> =>
    new Promise((resolve, reject) => {
      const w = spawn();
      const id = nextId++;
      pending.set(id, {
        resolve: (r) => {
          if ("error" in r)
            reject(new AiError("Unavailable", `the bundled embedding model failed: ${r.error}`, { transient: false }));
          else {
            if (!started) {
              started = true;
              opts.onStarted?.({ threads: r.threads, requested: threads });
            }
            resolve({ vectors: r.vectors, tokens: r.tokens });
          }
        },
        reject,
      });
      w.ref();
      w.postMessage({ id, texts } satisfies EmbedJob);
    });

  // One request at a time: a search query waits behind at most one indexing request (16 passages).
  let queue: Promise<unknown> = Promise.resolve();

  return {
    id: "in-process",
    available: () => modelInstalled(opts.modelsDir),
    countTokens: (text) => tok().encode(text).length,
    // eslint-disable-next-line require-yield
    async *stream(): AsyncIterable<StreamEvent> {
      throw new AiError("NotConfigured", "the bundled model only makes embeddings");
    },
    async embed(_t, req: EmbedRequest, signal: AbortSignal): Promise<EmbedResult> {
      const texts = req.inputType === "query" ? req.texts.map((x) => queryPrefix + x) : req.texts;
      const gen = generation;
      const job = queue.then(async () => {
        const vectors: Float32Array[] = [];
        let tokens = 0;
        for (let i = 0; i < texts.length; i += batchSize) {
          if (signal.aborted) throw new AiError("Timeout", "the embedding request was cancelled", { transient: false });
          if (gen !== generation) throw closedError();
          const r = await runBatch(texts.slice(i, i + batchSize));
          vectors.push(...r.vectors);
          tokens += r.tokens;
        }
        return {
          vectors,
          usage: { inputTokens: tokens, cachedTokens: 0, outputTokens: 0, exact: true },
          model: manifest.name,
        };
      });
      queue = job.catch(() => undefined);
      return job;
    },
    async close() {
      const w = worker;
      worker = undefined;
      generation++;
      failAll(closedError());
      await w?.terminate();
    },
  };
}

/** Leave one core for the server, and stop at four: more threads barely help a model this small. */
export function defaultThreads(): number {
  return Math.max(1, Math.min(4, availableParallelism() - 1));
}

function closedError(): AiError {
  return new AiError("Timeout", "the embedding model was closed", { transient: false });
}

function notInstalled(): AiError {
  return new AiError(
    "NotConfigured",
    `the bundled embedding model is not installed (run "node tools/models/fetch.ts")`,
    { transient: false },
  );
}
