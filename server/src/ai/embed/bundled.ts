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
/** Texts per message to the worker. */
const batchSize = 16;
/** A batch of 16 takes seconds; two minutes means the worker is stuck, even on a slow machine. */
const defaultBatchTimeoutMs = 120_000;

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
  /** Longest wait for one batch before the worker is treated as hung and replaced. */
  batchTimeoutMs?: number;
  /** Tests only: another worker script speaking the same protocol. */
  workerUrl?: URL;
}): BundledEmbedder {
  const dir = modelDir(opts.modelsDir);
  const threads = opts.threads && opts.threads > 0 ? opts.threads : defaultThreads();
  const batchTimeoutMs = opts.batchTimeoutMs ?? defaultBatchTimeoutMs;
  let tokenizer: WordPiece | undefined;
  let worker: Worker | undefined;
  let nextId = 1;
  let started = false;
  /** Bumped by close(): requests made before it stop at their next batch. */
  let generation = 0;
  /** Batches waiting for a reply, each settled exactly once: by its reply, or when its worker is retired. */
  const pending = new Map<number, { worker: Worker; settle: (r: EmbedReply | AiError) => void }>();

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

  /**
   * Stop using a worker: fail the batches it holds with `error` and terminate it. A reply it sends later
   * finds no pending batch and is ignored; the next batch starts a new worker.
   */
  const retire = (w: Worker, error: AiError): void => {
    if (worker === w) worker = undefined;
    for (const [id, p] of pending) {
      if (p.worker !== w) continue;
      pending.delete(id);
      p.settle(error);
    }
    void w.terminate();
  };

  // The model runs in a worker thread, so inference never blocks the server's event loop. The worker
  // starts on first use and is unref'd while idle, so it never keeps a process alive on its own.
  const spawn = (): Worker => {
    if (worker) return worker;
    if (!modelInstalled(opts.modelsDir)) throw notInstalled();
    const w = new Worker(opts.workerUrl ?? new URL("./embed-worker.ts", import.meta.url), {
      workerData: { loreEmbed: true, dir, threads } satisfies EmbedWorkerData,
    });
    w.unref();
    w.on("message", (m: EmbedReply) => {
      const p = pending.get(m.id);
      if (!p || p.worker !== w) return;
      pending.delete(m.id);
      if (![...pending.values()].some((x) => x.worker === w)) w.unref();
      p.settle(m);
    });
    // A worker that dies fails what it was running as a transient error, so the layer and the job retry.
    w.on("error", (e: Error) =>
      retire(w, new AiError("Unavailable", `the bundled embedding model failed: ${e.message}`)),
    );
    w.on("exit", () => retire(w, new AiError("Unavailable", "the bundled embedding model stopped")));
    worker = w;
    return w;
  };

  const runBatch = (texts: string[], signal: AbortSignal): Promise<{ vectors: Float32Array[]; tokens: number }> =>
    new Promise((resolve, reject) => {
      const w = spawn();
      const id = nextId++;
      // Cancelled or hung mid-batch: the worker cannot be interrupted, so it is replaced (the queue must
      // not wait on it).
      const onAbort = (): void =>
        retire(w, new AiError("Timeout", "the embedding request was cancelled", { transient: false }));
      const timer = setTimeout(
        () => retire(w, new AiError("Timeout", "the bundled embedding model did not answer in time")),
        batchTimeoutMs,
      );
      signal.addEventListener("abort", onAbort, { once: true });
      pending.set(id, {
        worker: w,
        settle: (r) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          if (r instanceof AiError) return reject(r);
          if ("error" in r) {
            // A missing or unreadable model is permanent; anything else may pass on a retry.
            return reject(
              new AiError("Unavailable", `the bundled embedding model failed: ${r.error}`, { transient: !r.permanent }),
            );
          }
          if (!started) {
            started = true;
            opts.onStarted?.({ threads: r.threads, requested: threads });
          }
          resolve({ vectors: r.vectors, tokens: r.tokens });
        },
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
          const r = await runBatch(texts.slice(i, i + batchSize), signal);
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
      generation++;
      const w = worker;
      if (w) {
        retire(w, closedError());
        await w.terminate();
      }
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
