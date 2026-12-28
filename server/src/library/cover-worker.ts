// SPDX-License-Identifier: AGPL-3.0-only
// Decodes and scales one uploaded cover in a worker thread (LIB-32), so a slow or hostile image never
// stalls the server for everyone else. Covers run one at a time and each has a time and memory limit.
import { parentPort, Worker, workerData } from "node:worker_threads";
import { type CoverResult, makeCover } from "./covers.ts";

interface CoverJob {
  bytes: Uint8Array;
  maxPixels: number;
}

const TIMEOUT_MS = 20_000;
/** Uploads waiting for their turn; each holds its image in memory. */
const MAX_WAITING = 8;

let queue: Promise<unknown> = Promise.resolve();
let waiting = 0;

export class CoverQueueFullError extends Error {}

export function makeCoverInWorker(bytes: Buffer, maxPixels: number, timeoutMs = TIMEOUT_MS): Promise<CoverResult> {
  if (waiting >= MAX_WAITING) return Promise.reject(new CoverQueueFullError("too many covers are waiting"));
  waiting++;
  const run = queue.then(() => decodeInWorker({ bytes, maxPixels }, timeoutMs)).finally(() => waiting--);
  queue = run.catch(() => undefined);
  return run;
}

function decodeInWorker(job: CoverJob, timeoutMs: number): Promise<CoverResult> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { loreCover: true, job },
      resourceLimits: { maxOldGenerationSizeMb: 512 },
      stdout: true,
      stderr: true,
    });
    const done = (r: CoverResult): void => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(r);
    };
    const failed = (): void => done({ ok: false, reason: "the image could not be decoded" });
    const timer = setTimeout(() => done({ ok: false, reason: "the image took too long to decode" }), timeoutMs);
    worker.once("message", (r: CoverResult) =>
      // Buffers cross the thread boundary as plain byte arrays.
      done(r.ok ? { ...r, images: r.images.map((i) => ({ ...i, data: Buffer.from(i.data) })) } : r),
    );
    worker.once("error", failed);
    worker.once("exit", failed);
  });
}

if (parentPort && workerData && (workerData as { loreCover?: boolean }).loreCover) {
  const { bytes, maxPixels } = (workerData as { job: CoverJob }).job;
  parentPort.postMessage(makeCover(Buffer.from(bytes), maxPixels));
}
