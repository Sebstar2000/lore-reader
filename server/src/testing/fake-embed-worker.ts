// SPDX-License-Identifier: AGPL-3.0-only
// A stand-in for the bundled embedding model's worker (same protocol as ai/embed/embed-worker.ts), for
// testing how the parent handles failures without the model weights. Each text is a command:
//   "hang"         never answer this batch
//   "crash"        exit the worker thread
//   "fail-once"    answer with a recoverable error the first time this worker sees it
//   "missing"      answer with a permanent error (as for a missing model file)
//   anything else  a 4-dimensional vector [length, 1, 0, 0]
import { parentPort, workerData } from "node:worker_threads";
import type { EmbedJob, EmbedReply } from "../ai/embed/embed-worker.ts";

const seen = new Set<string>();
if (parentPort && (workerData as { loreEmbed?: boolean } | undefined)?.loreEmbed) {
  const port = parentPort;
  port.on("message", (job: EmbedJob) => {
    if (job.texts.includes("hang")) return;
    if (job.texts.includes("crash")) process.exit(1);
    if (job.texts.includes("missing")) {
      port.postMessage({ id: job.id, error: "ENOENT: model.onnx", permanent: true } satisfies EmbedReply);
      return;
    }
    if (job.texts.includes("fail-once") && !seen.has("fail-once")) {
      seen.add("fail-once");
      port.postMessage({ id: job.id, error: "inference failed", permanent: false } satisfies EmbedReply);
      return;
    }
    const vectors = job.texts.map((t) => new Float32Array([t.length, 1, 0, 0]));
    port.postMessage({ id: job.id, vectors, tokens: job.texts.length, threads: 1 } satisfies EmbedReply);
  });
}
