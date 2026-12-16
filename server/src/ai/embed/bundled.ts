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
import { wordPiece, type WordPiece } from "./wordpiece.ts";
import manifest from "./model.json" with { type: "json" };

export const bundledModel = manifest;

/** The repository's models directory (the image copies it to /app/models). */
export const defaultModelsDir = path.resolve(import.meta.dirname, "../../../../models");

export const queryPrefix = "Represent this sentence for searching relevant passages: ";
const maxTokens = 512;
const batchSize = 8;

type Ort = typeof import("onnxruntime-web");
type Session = import("onnxruntime-web").InferenceSession;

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

export function bundledEmbedder(opts: { modelsDir: string; threads?: number }): BundledEmbedder {
  const dir = modelDir(opts.modelsDir);
  let tokenizer: WordPiece | undefined;
  let session: Promise<{ ort: Ort; session: Session }> | undefined;
  // One inference at a time: ONNX Runtime already spreads one run across its threads.
  let queue: Promise<unknown> = Promise.resolve();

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

  const load = (): Promise<{ ort: Ort; session: Session }> =>
    (session ??= (async () => {
      if (!modelInstalled(opts.modelsDir)) throw notInstalled();
      const ort = await import("onnxruntime-web");
      ort.env.wasm.numThreads =
        opts.threads && opts.threads > 0 ? opts.threads : Math.max(1, Math.min(4, availableParallelism() - 1));
      const s = await ort.InferenceSession.create(readFileSync(path.join(dir, "onnx/model.onnx")), {
        executionMode: "sequential",
        graphOptimizationLevel: "all",
      });
      return { ort, session: s };
    })().catch((e: unknown) => {
      session = undefined;
      throw e;
    }));

  const run = async (texts: string[]): Promise<{ vectors: Float32Array[]; tokens: number }> => {
    const { ort, session: s } = await load();
    const t = tok();
    const encoded = texts.map((x) => [t.cls, ...t.encode(x).slice(0, maxTokens - 2), t.sep]);
    const len = Math.max(...encoded.map((e) => e.length));
    const n = texts.length;
    const ids = new BigInt64Array(n * len);
    const mask = new BigInt64Array(n * len);
    encoded.forEach((e, i) =>
      e.forEach((v, j) => {
        ids[i * len + j] = BigInt(v);
        mask[i * len + j] = 1n;
      }),
    );
    const out = await s.run({
      input_ids: new ort.Tensor("int64", ids, [n, len]),
      attention_mask: new ort.Tensor("int64", mask, [n, len]),
      token_type_ids: new ort.Tensor("int64", new BigInt64Array(n * len), [n, len]),
    });
    const hidden = out[s.outputNames[0]!]!;
    const dims = hidden.dims[2]!;
    const data = hidden.data as Float32Array;
    const vectors = encoded.map((_, i) => {
      const v = data.slice(i * len * dims, i * len * dims + dims);
      let norm = 0;
      for (const x of v) norm += x * x;
      norm = Math.sqrt(norm) || 1;
      for (let k = 0; k < v.length; k++) v[k] = v[k]! / norm;
      return v;
    });
    return { vectors, tokens: encoded.reduce((a, e) => a + e.length, 0) };
  };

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
      const job = queue.then(async () => {
        const vectors: Float32Array[] = [];
        let tokens = 0;
        for (let i = 0; i < texts.length; i += batchSize) {
          if (signal.aborted) throw new AiError("Timeout", "the embedding request was cancelled", { transient: false });
          const r = await run(texts.slice(i, i + batchSize));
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
      const s = await session?.catch(() => undefined);
      session = undefined;
      await s?.session.release();
    },
  };
}

function notInstalled(): AiError {
  return new AiError(
    "NotConfigured",
    `the bundled embedding model is not installed (run "node tools/models/fetch.ts")`,
    { transient: false },
  );
}
