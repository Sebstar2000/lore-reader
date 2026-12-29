// SPDX-License-Identifier: AGPL-3.0-only
// The one way importers reach a source (LIB-54, C3): requests to a source go one at a time with at least
// the adapter's interval between them, carry a generic client name and nothing about the instance or its
// users, follow no redirect to another scheme, and are held to a size limit and a timeout.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { serverVersion } from "../version.ts";

/** The generic client name sent to every source (LIB-54): the software and its version, nothing else. */
export const importerUserAgent = `LoreReader/${serverVersion} (self-hosted e-reader; public-domain importer)`;

export interface TransportResponse {
  status: number;
  body: Buffer;
}

/** Sends one GET. Tests replace it; the default uses fetch. */
export type Transport = (
  url: string,
  init: { headers: Record<string, string>; maxBytes: number; timeoutMs: number },
) => Promise<TransportResponse>;

export class SourceError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "SourceError";
    this.status = status;
  }
}

export const fetchTransport: Transport = async (url, init) => {
  const signal = AbortSignal.timeout(init.timeoutMs);
  let at = new URL(url);
  let res: Response;
  for (let hops = 0; ; hops++) {
    res = await fetch(at, { headers: init.headers, redirect: "manual", signal });
    const location = res.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(res.status) || location === null) break;
    await res.body?.cancel();
    // A redirect may stay on the requested host only, and never drops to plain HTTP (SRV-75). It is checked
    // before it is followed, so the source cannot make the server send a request anywhere else.
    const next = URL.canParse(location, at) ? new URL(location, at) : null;
    const allowed = next && (next.protocol === at.protocol || next.protocol === "https:") && next.host === at.host;
    if (!allowed) throw new SourceError("the source redirected to another host");
    if (hops >= 5) throw new SourceError("the source redirected too many times");
    at = next;
  }
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > init.maxBytes) {
    await res.body?.cancel();
    throw new SourceError(`the file is larger than ${init.maxBytes} bytes`);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  if (res.body) {
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > init.maxBytes) throw new SourceError(`the file is larger than ${init.maxBytes} bytes`);
      chunks.push(Buffer.from(chunk));
    }
  }
  return { status: res.status, body: Buffer.concat(chunks) };
};

export interface SourceClientOptions {
  transport: Transport;
  minIntervalMs: number;
  timeoutMs?: number;
  /** Waits (tests pass one that does not). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Cache for downloads (LIB-54): a directory and how long a cached file is used. */
  cache?: { dir: string; maxAgeMs: number };
}

export class SourceClient {
  private readonly o: Required<Omit<SourceClientOptions, "cache">> & Pick<SourceClientOptions, "cache">;
  private chain: Promise<unknown> = Promise.resolve();
  private last = Number.NEGATIVE_INFINITY;

  constructor(o: SourceClientOptions) {
    this.o = {
      timeoutMs: 120_000,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
      ...o,
    };
  }

  /**
   * GET a URL, rate-limited. A status other than 200 is a SourceError carrying the status. With `cached`,
   * a copy fetched within the cache's age is used instead of asking the source again.
   */
  async get(url: string, maxBytes: number, cached = false): Promise<Buffer> {
    const file =
      cached && this.o.cache ? path.join(this.o.cache.dir, createHash("sha256").update(url).digest("hex")) : null;
    if (file) {
      const s = await stat(file).catch(() => null);
      if (s && s.size <= maxBytes && this.o.now() - s.mtimeMs < this.o.cache!.maxAgeMs) return readFile(file);
    }
    const body = await this.request(url, maxBytes);
    if (file) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file + ".partial", body);
      await rename(file + ".partial", file);
    }
    return body;
  }

  private request(url: string, maxBytes: number): Promise<Buffer> {
    const run = this.chain.then(async () => {
      const wait = this.last + this.o.minIntervalMs - this.o.now();
      if (wait > 0) await this.o.sleep(wait);
      this.last = this.o.now();
      let res: TransportResponse;
      try {
        res = await this.o.transport(url, {
          headers: { "user-agent": importerUserAgent, accept: "*/*" },
          maxBytes,
          timeoutMs: this.o.timeoutMs,
        });
      } catch (e) {
        if (e instanceof SourceError) throw e;
        throw new SourceError(`the source could not be reached: ${(e as Error).message}`);
      } finally {
        this.last = this.o.now();
      }
      if (res.status !== 200) throw new SourceError(`the source answered ${res.status}`, res.status);
      return res.body;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }
}
