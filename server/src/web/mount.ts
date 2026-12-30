// SPDX-License-Identifier: AGPL-3.0-only
// The web app, mounted as a request handler inside the server process (WEB-O1: one container, one process).
// Page requests go to the built SvelteKit app; its own server code reaches the data only through the public
// API, over loopback HTTP, with the browser's cookie and origin forwarded (WEB-1). Static assets are served
// from the build's client directory.
import { existsSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { problems } from "../http/problem.ts";
import { sendOpenFile } from "../http/send-file.ts";
import { requestTarget } from "../http/server.ts";
import type { Logger } from "../log/logger.ts";

/** What the server tells a page request about itself. */
export interface WebRequestInfo {
  clientAddress: string;
  log: Logger;
  /** Calls the public API as the browser that made this request. */
  api: (path: string, init?: RequestInit) => Promise<Response>;
}

export interface WebApp {
  /** True when this request is for the web app (not the API, health or another server route). */
  owns(pathname: string): boolean;
  handle(req: IncomingMessage, res: ServerResponse, info: WebRequestInfo): Promise<void>;
}

/** Where the built web app lives, relative to this file: `web/build` in the repository and the image. */
export const defaultWebBuild = path.resolve(import.meta.dirname, "../../../web/build");

// Minimal shapes of the SvelteKit build output this module uses.
interface KitServer {
  init(opts: { env: Record<string, string | undefined>; read?: (file: string) => ReadableStream }): Promise<void>;
  respond(request: Request, opts: { getClientAddress: () => string; platform?: unknown }): Promise<Response>;
}

/**
 * Pass a body through, failing once it exceeds `limit` bytes (SRV-74; a declared length was checked before).
 * `over` records it, so the page's answer becomes a 413 whatever the app made of the broken body.
 */
function limited(limit: number, over: { exceeded: boolean }): Transform {
  let size = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      if (size > limit) over.exceeded = true;
      done(over.exceeded ? new Error("request body too large") : null, chunk);
    },
  });
}

/** The requested page's address. The server let through only targets that name a path (`requestTarget`). */
function pageUrl(req: IncomingMessage, origin: string): URL {
  const { pathname, search } = requestTarget(req.url);
  return new URL(origin + pathname + search);
}

const pageMethods = new Set(["GET", "HEAD", "POST", "OPTIONS", "PUT", "PATCH", "DELETE"]);

/** The Node request as a fetch `Request`. */
function toRequest(req: IncomingMessage, origin: string, maxBodyBytes: number, over: { exceeded: boolean }): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (k.startsWith(":") || v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) headers.append(k, one);
  }
  const method = req.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  return new Request(pageUrl(req, origin), {
    method,
    headers,
    ...(hasBody
      ? { body: Readable.toWeb(req.pipe(limited(maxBodyBytes, over))) as ReadableStream, duplex: "half" }
      : {}),
  });
}

/** Write a fetch `Response` to the Node response. */
async function sendResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  for (const [k, v] of response.headers) {
    if (k !== "set-cookie") res.setHeader(k, v);
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) res.setHeader("set-cookie", cookies);
  if (!response.body) {
    res.end();
    return;
  }
  await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream), res);
}

const mimeTypes: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * Load the built web app from `dir`. Returns null when there is no build (an API-only server, as in most
 * server tests); the server then answers 404 for pages.
 */
export async function loadWebApp(dir: string, publicOrigin: string, maxBodyBytes: number): Promise<WebApp | null> {
  const serverEntry = path.join(dir, "server", "index.js");
  if (!existsSync(serverEntry)) return null;
  const clientDir = path.join(dir, "client");
  const { Server } = (await import(pathToFileURL(serverEntry).href)) as { Server: new (m: unknown) => KitServer };
  const { manifest } = (await import(pathToFileURL(path.join(dir, "server", "manifest.js")).href)) as {
    manifest: { app_dir: string; assets: Set<string> };
  };
  const kit = new Server(manifest);
  await kit.init({ env: {} });
  const appPrefix = `/${manifest.app_dir}/`;

  const staticFile = (pathname: string): string | null => {
    if (!pathname.startsWith(appPrefix) && !manifest.assets.has(pathname.slice(1))) return null;
    try {
      const file = path.join(clientDir, decodeURIComponent(pathname));
      if (!file.startsWith(clientDir + path.sep)) return null;
      return statSync(file).isFile() ? file : null;
    } catch {
      return null;
    }
  };

  return {
    owns: (pathname) => pathname !== "/healthz" && pathname !== "/api" && !pathname.startsWith("/api/"),
    async handle(req, res, info) {
      if (!pageMethods.has(req.method ?? "GET")) throw problems.methodNotAllowed([...pageMethods]);
      const url = pageUrl(req, publicOrigin);
      const file = req.method === "GET" || req.method === "HEAD" ? staticFile(url.pathname) : null;
      if (file) {
        // Opened before answering, so a file that cannot be opened is a server error, not a crash.
        const fh = req.method === "HEAD" ? null : await open(file);
        res.statusCode = 200;
        res.setHeader("content-type", mimeTypes[path.extname(file)] ?? "application/octet-stream");
        res.setHeader(
          "cache-control",
          url.pathname.startsWith(`${appPrefix}immutable/`) ? "public, max-age=31536000, immutable" : "no-cache",
        );
        if (!fh) {
          res.end();
          return;
        }
        await sendOpenFile(fh, res, info.log);
        return;
      }
      const over = { exceeded: false };
      let response: Response | undefined;
      try {
        response = await kit.respond(toRequest(req, publicOrigin, maxBodyBytes, over), {
          getClientAddress: () => info.clientAddress,
          platform: { api: info.api },
        });
      } finally {
        if (over.exceeded) {
          await response?.body?.cancel();
          // eslint-disable-next-line no-unsafe-finally -- the size refusal wins over whatever the app answered
          throw problems.bodyTooLarge(maxBodyBytes);
        }
      }
      await sendResponse(res, response);
    },
  };
}
