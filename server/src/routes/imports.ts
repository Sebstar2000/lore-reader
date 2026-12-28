// SPDX-License-Identifier: AGPL-3.0-only
// Import and canonical text routes (LIB §6.1, §6.3). Uploads are the raw file as the request body, one
// file per request (LIB-8: several files are several requests, each with its own import record).
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { ProblemError, problems } from "../http/problem.ts";
import type { RouteDef } from "../http/router.ts";
import type { ImportService } from "../library/imports.ts";
import { type CanonicalText, TextError } from "../library/text.ts";
import { me } from "./accounts.ts";

function textProblem(e: unknown): never {
  if (e instanceof TextError) {
    if (e.code === "unknown-content-version")
      throw new ProblemError(404, "text.unknown-content-version", "Unknown content version", e.message);
    if (e.code === "unknown-section") throw new ProblemError(404, "text.unknown-section", "Unknown section", e.message);
    throw new ProblemError(400, "text.invalid-locator", "Invalid locator", e.message);
  }
  throw e;
}

function revisionOf(body: unknown): number {
  const r = (body as { revision?: unknown } | undefined)?.revision;
  if (typeof r !== "number" || !Number.isInteger(r) || r < 1)
    throw problems.validation([{ path: "revision", code: "invalid" }]);
  return r;
}

export function importRoutes(d: {
  imports: ImportService;
  text: CanonicalText;
  dataDir: string;
  maxUploadBytes: number;
}): RouteDef[] {
  const { imports, text } = d;
  return [
    {
      method: "POST",
      path: "/api/v1/imports",
      access: "user",
      operationId: "startImport",
      maxBodyBytes: d.maxUploadBytes,
      handler: async (ctx) => {
        const p = me(ctx);
        const q = ctx.url.searchParams;
        const fileName = (q.get("fileName") ?? "").trim();
        if (!fileName || fileName.length > 255 || /[\\/]/.test(fileName) || fileName.includes("\0")) {
          throw problems.validation([{ path: "fileName", code: "invalid" }]);
        }
        const visibility = q.get("visibility") ?? "library";
        if (visibility !== "library" && visibility !== "private")
          throw problems.validation([{ path: "visibility", code: "invalid" }]);
        const allowDuplicate = q.get("allowDuplicate") === "true";
        const targetBookId = q.get("targetBookId") ?? undefined;
        const staged = await imports.receive(ctx.req);
        try {
          await ctx.recheck();
        } catch (e) {
          await imports.discard(staged);
          throw e;
        }
        const record = await imports.start({
          staged,
          userId: p.userId,
          role: me(ctx).role,
          fileName,
          ...(targetBookId !== undefined ? { targetBookId } : {}),
          options: { visibility, allowDuplicate },
        });
        return { status: 202, json: record };
      },
    },
    {
      method: "GET",
      path: "/api/v1/imports/{importId}",
      access: "user",
      operationId: "getImport",
      handler: (ctx) => ({ status: 200, json: imports.get(ctx.params["importId"]!, me(ctx).userId) }),
    },
    {
      method: "POST",
      path: "/api/v1/imports/{importId}/preflight",
      access: "user",
      operationId: "updatePreflight",
      handler: async (ctx) => {
        const body = (await ctx.body()) as { revision?: unknown; edits?: unknown } | undefined;
        const record = await imports.updatePreflight(
          ctx.params["importId"]!,
          me(ctx).userId,
          me(ctx).role,
          revisionOf(body),
          body?.edits,
        );
        return { status: 200, json: record };
      },
    },
    {
      method: "POST",
      path: "/api/v1/imports/{importId}/confirm",
      access: "user",
      operationId: "confirmImport",
      handler: async (ctx) => {
        const body = await ctx.body();
        return { status: 200, json: await imports.confirm(ctx.params["importId"]!, me(ctx).userId, revisionOf(body)) };
      },
    },
    {
      method: "POST",
      path: "/api/v1/imports/{importId}/cancel",
      access: "user",
      operationId: "cancelImport",
      handler: async (ctx) => ({ status: 200, json: await imports.cancel(ctx.params["importId"]!, me(ctx).userId) }),
    },
    {
      method: "POST",
      path: "/api/v1/books/{bookId}/reconvert",
      access: "user",
      operationId: "reconvertBook",
      handler: async (ctx) => {
        const p = me(ctx);
        const body = (await ctx.body()) as { edits?: unknown } | undefined;
        return { status: 202, json: await imports.reconvert(ctx.params["bookId"]!, p.userId, p.role, body?.edits) };
      },
    },
    {
      method: "GET",
      path: "/api/v1/books/{bookId}/text",
      access: "user",
      operationId: "getTextManifest",
      handler: (ctx) => {
        try {
          const v = ctx.url.searchParams.get("version") ?? undefined;
          return { status: 200, json: text.getManifest(ctx.params["bookId"]!, v) };
        } catch (e) {
          return textProblem(e);
        }
      },
    },
    {
      method: "GET",
      path: "/api/v1/books/{bookId}/text/sections/{sectionId}",
      access: "user",
      operationId: "getTextSection",
      handler: (ctx) => {
        try {
          const v = ctx.url.searchParams.get("version") ?? undefined;
          const r = text.getSection(ctx.params["bookId"]!, ctx.params["sectionId"]!, v);
          return { status: 200, json: { contentVersion: text.version(ctx.params["bookId"]!, v), ...r } };
        } catch (e) {
          return textProblem(e);
        }
      },
    },
    {
      method: "GET",
      path: "/api/v1/books/{bookId}/assets/{assetId}",
      access: "user",
      operationId: "getAsset",
      handler: async (ctx) => {
        const a = text.getAsset(ctx.params["bookId"]!, ctx.params["assetId"]!);
        if (!a) throw new ProblemError(404, "text.unknown-asset", "Unknown asset");
        // Open before answering, so a missing file is a server error, not a broken stream.
        const file = await open(path.join(d.dataDir, a.file));
        const res = ctx.res;
        res.statusCode = 200;
        res.setHeader("content-type", a.mediaType);
        res.setHeader("content-length", String(a.size));
        // Assets are content-addressed and sanitised; still, never let a browser run them (SVG).
        res.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
        res.setHeader("x-content-type-options", "nosniff");
        res.setHeader("cache-control", "private, max-age=31536000, immutable");
        res.setHeader("vary", "Cookie"); // Another account in this browser asks again (P7).
        // pipeline closes the file if the client goes away (a bare pipe leaks it to the garbage collector).
        void pipeline(file.createReadStream(), res).catch(() => res.destroy());
        return { streamed: true };
      },
    },
  ];
}
