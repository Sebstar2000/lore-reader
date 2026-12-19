// SPDX-License-Identifier: AGPL-3.0-only
// Runs the bundled embedding model in a worker thread. ONNX Runtime's WebAssembly build computes on the
// thread that calls it, so on the main thread one batch blocked every request the server was serving
// (an import froze the site for minutes). Here it blocks only this worker; ONNX Runtime still spreads
// each run across its own threads.
//
// Protocol: the parent sends { id, texts } (texts already prefixed for queries) and gets back
// { id, vectors, tokens } with one L2-normalised [CLS] vector per text, or { id, error, permanent }. The
// parent sends one batch at a time and replaces a worker that is cancelled or does not answer.
import { readFileSync } from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { wordPiece, type WordPiece } from "./wordpiece.ts";

export interface EmbedWorkerData {
  loreEmbed: true;
  dir: string;
  threads: number;
}
export interface EmbedJob {
  id: number;
  texts: string[];
}
export type EmbedReply =
  | { id: number; vectors: Float32Array[]; tokens: number; threads: number }
  | { id: number; error: string; permanent: boolean };

const maxTokens = 512;

type Ort = typeof import("onnxruntime-web");
type Session = import("onnxruntime-web").InferenceSession;

export interface Inference {
  run(texts: string[]): Promise<{ vectors: Float32Array[]; tokens: number }>;
  /** The thread count ONNX Runtime settled on (it falls back to 1 where threads are unavailable). */
  threads(): number;
}

export function inference(dir: string, threads: number): Inference {
  let tokenizer: WordPiece | undefined;
  let loaded: Promise<{ ort: Ort; session: Session }> | undefined;
  let ortRef: Ort | undefined;
  const tok = (): WordPiece => {
    if (!tokenizer) {
      const tj = JSON.parse(readFileSync(path.join(dir, "tokenizer.json"), "utf8")) as {
        model: { vocab: Record<string, number> };
      };
      tokenizer = wordPiece(tj.model.vocab);
    }
    return tokenizer;
  };
  const load = (): Promise<{ ort: Ort; session: Session }> =>
    (loaded ??= (async () => {
      const ort = await import("onnxruntime-web");
      ortRef = ort;
      ort.env.wasm.numThreads = threads;
      const session = await ort.InferenceSession.create(readFileSync(path.join(dir, "onnx/model.onnx")), {
        executionMode: "sequential",
        graphOptimizationLevel: "all",
      });
      return { ort, session };
    })().catch((e: unknown) => {
      loaded = undefined;
      throw e;
    }));

  /** One padded batch. Callers group texts of similar length, since every text pays for the longest. */
  const batch = async (encoded: number[][]): Promise<Float32Array[]> => {
    const { ort, session } = await load();
    const len = Math.max(...encoded.map((e) => e.length));
    const n = encoded.length;
    const ids = new BigInt64Array(n * len);
    const mask = new BigInt64Array(n * len);
    encoded.forEach((e, i) =>
      e.forEach((v, j) => {
        ids[i * len + j] = BigInt(v);
        mask[i * len + j] = 1n;
      }),
    );
    const out = await session.run({
      input_ids: new ort.Tensor("int64", ids, [n, len]),
      attention_mask: new ort.Tensor("int64", mask, [n, len]),
      token_type_ids: new ort.Tensor("int64", new BigInt64Array(n * len), [n, len]),
    });
    const hidden = out[session.outputNames[0]!]!;
    const dims = hidden.dims[2]!;
    const data = hidden.data as Float32Array;
    return encoded.map((_, i) => {
      const v = data.slice(i * len * dims, i * len * dims + dims);
      let norm = 0;
      for (const x of v) norm += x * x;
      norm = Math.sqrt(norm) || 1;
      for (let k = 0; k < v.length; k++) v[k] = v[k]! / norm;
      return v;
    });
  };

  return {
    threads: () => (ortRef ? Number(ortRef.env.wasm.numThreads) || 1 : threads),
    async run(texts) {
      const t = tok();
      const encoded = texts.map((x) => [t.cls, ...t.encode(x).slice(0, maxTokens - 2), t.sep]);
      // Shortest first, in runs of four: padding to the longest text in a run wastes far less than
      // padding a whole request to its longest passage. Results go back in the caller's order.
      const order = encoded.map((_, i) => i).sort((a, b) => encoded[a]!.length - encoded[b]!.length);
      const vectors: Float32Array[] = new Array<Float32Array>(texts.length);
      for (let i = 0; i < order.length; i += 4) {
        const idx = order.slice(i, i + 4);
        const vs = await batch(idx.map((k) => encoded[k]!));
        idx.forEach((k, j) => (vectors[k] = vs[j]!));
      }
      return { vectors, tokens: encoded.reduce((a, e) => a + e.length, 0) };
    },
  };
}

const data = workerData as EmbedWorkerData | undefined;
if (parentPort && data?.loreEmbed) {
  const port = parentPort;
  const engine = inference(data.dir, data.threads);
  // One job at a time, in arrival order.
  let chain: Promise<void> = Promise.resolve();
  port.on("message", (job: EmbedJob) => {
    chain = chain.then(async () => {
      try {
        const r = await engine.run(job.texts);
        const reply: EmbedReply = { id: job.id, vectors: r.vectors, tokens: r.tokens, threads: engine.threads() };
        port.postMessage(
          reply,
          r.vectors.map((v) => v.buffer as ArrayBuffer),
        );
      } catch (e) {
        // A model file that is missing or unreadable will not appear on a retry; anything else might pass.
        const code = (e as NodeJS.ErrnoException | undefined)?.code;
        const permanent = code === "ENOENT" || code === "EACCES" || code === "EISDIR";
        port.postMessage({
          id: job.id,
          error: e instanceof Error ? e.message : String(e),
          permanent,
        } satisfies EmbedReply);
      }
    });
  });
}
