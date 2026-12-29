// SPDX-License-Identifier: AGPL-3.0-only
// Server-sent events (SRV-64): numbered events, a heartbeat comment at least every 15 seconds, a final
// event at the end (also on shutdown), and errors as an `error` event carrying the problem shape.
import type { ServerResponse } from "node:http";
import type { Problem } from "./problem.ts";

export const heartbeatMs = 15_000;

export interface SseStream {
  /** `id` overrides the stream's own counter, for events a client may resume from (CONV-16). */
  send(event: string, data: unknown, id?: number): void;
  error(problem: Problem): void;
  /** Send the final event and close. Safe to call more than once. */
  end(data?: unknown): void;
  readonly closed: boolean;
}

export interface SseOptions {
  heartbeatMs?: number;
  /** Fires when the server shuts down or the session ends; the stream ends with a final event saying so. */
  shutdown?: AbortSignal;
}

export function openSse(res: ServerResponse, opts: SseOptions = {}): SseStream {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    // Ask nginx and similar proxies not to buffer the stream (SRV-8).
    "x-accel-buffering": "no",
  });
  res.flushHeaders();
  let id = 0;
  let closed = false;
  const write = (chunk: string): void => {
    if (!closed) res.write(chunk);
  };
  const frame = (event: string, data: unknown, explicit?: number): void => {
    id = explicit ?? id + 1;
    write(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const timer = setInterval(() => write(": heartbeat\n\n"), opts.heartbeatMs ?? heartbeatMs);
  const stream: SseStream = {
    send: (event, data, explicit) => frame(event, data, explicit),
    error: (problem) => frame("error", problem),
    end: (data) => {
      if (closed) return;
      frame("end", data ?? {});
      closed = true;
      clearInterval(timer);
      opts.shutdown?.removeEventListener("abort", onShutdown);
      res.end();
    },
    get closed() {
      return closed;
    },
  };
  const onShutdown = (): void => {
    const why: unknown = opts.shutdown?.reason;
    stream.end({ reason: typeof why === "string" ? why : "shutdown" });
  };
  opts.shutdown?.addEventListener("abort", onShutdown, { once: true });
  res.on("close", () => {
    closed = true;
    clearInterval(timer);
    opts.shutdown?.removeEventListener("abort", onShutdown);
  });
  return stream;
}
