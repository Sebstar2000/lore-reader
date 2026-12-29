// SPDX-License-Identifier: AGPL-3.0-only
// Library routes (LIB §6.5, SRV-40 to SRV-42): books on shelves, browsing and search, metadata, covers,
// profiles, deleting a book and downloading its source, contributors, storage, library settings, notices
// and the bundled sample books.
//
// Every route here with `{bookId}` is checked by the HTTP pipeline's access rule before it runs.
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import type { DatabaseSync } from "node:sqlite";
import { bookUserDataQueries } from "../access/books.ts";
import { libraryShelfId, personalShelfId } from "../accounts/users.ts";
import type { Accounts } from "../accounts/service.ts";
import { transaction } from "../db/database.ts";
import type { Clock } from "../determinism.ts";
import { parsePageRequest } from "../http/pagination.ts";
import { ProblemError, problems } from "../http/problem.ts";
import type { RequestContext, RouteDef } from "../http/router.ts";
import { isSortKey, type ListFilter, type LibraryService } from "../library/library.ts";
import { listProfiles } from "../library/profiles.ts";
import type { SampleBooks } from "../library/samples.ts";
import { PRIVATE_SQL } from "../library/storage.ts";
import type { CoverSize } from "../library/types.ts";
import type { Settings } from "../settings.ts";
import { me } from "./accounts.ts";

export interface BookRouteDeps {
  db: DatabaseSync;
  clock: Clock;
  library: LibraryService;
  settings: Settings;
  accounts: Accounts;
  samples: SampleBooks;
  maxImagePixels: number;
  maxUploadBytes: number;
}

const COVER_MAX_BYTES = 20 * 1024 * 1024;

async function readRaw(ctx: RequestContext, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of ctx.req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw problems.bodyTooLarge(limit);
    chunks.push(chunk as Buffer);
  }
  await ctx.recheck();
  if (size === 0) throw problems.validation([{ path: "body", code: "empty" }], "The upload is empty.");
  return Buffer.concat(chunks);
}

async function object(ctx: RequestContext): Promise<Record<string, unknown>> {
  const body = await ctx.body();
  if (body === undefined) return {};
  if (typeof body !== "object" || body === null || Array.isArray(body))
    throw problems.validation([], "The body must be a JSON object.");
  return body as Record<string, unknown>;
}

/** Stream a stored file, opened first so a missing file is a server error, not a broken response. */
async function sendFile(
  ctx: RequestContext,
  file: string,
  headers: Record<string, string>,
): Promise<{ streamed: true }> {
  const fh = await open(file);
  let size: number;
  try {
    size = (await fh.stat()).size;
  } catch (e) {
    await fh.close();
    throw e;
  }
  const res = ctx.res;
  res.statusCode = 200;
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.setHeader("content-length", String(size));
  res.setHeader("x-content-type-options", "nosniff");
  // pipeline closes the file when the client goes away; a bare pipe would leave it to the garbage
  // collector, which Node treats as a fatal error.
  void pipeline(fh.createReadStream(), res).catch(() => res.destroy());
  return { streamed: true };
}

function oneOf<T extends string>(q: URLSearchParams, name: string, values: readonly T[]): T | undefined {
  const v = q.get(name);
  if (v === null || v === "") return undefined;
  if (!(values as readonly string[]).includes(v)) throw problems.validation([{ path: name, code: "invalid" }]);
  return v as T;
}

export function bookRoutes(d: BookRouteDeps): RouteDef[] {
  const { db, library } = d;
  const settingsView = (): Record<string, unknown> => ({
    membersMayAdd: d.settings.get("library.membersMayAdd"),
    aiCheck: d.settings.get("library.aiCheck"),
    uploadLimitBytes: d.settings.get("library.uploadLimitBytes"),
    maxUploadBytes: d.maxUploadBytes,
    privateQuotaBytes: d.settings.get("library.privateQuotaBytes"),
    freeSpaceWarningBytes: d.settings.get("storage.freeSpaceWarningBytes"),
  });
  return [
    {
      method: "GET",
      path: "/api/v1/books",
      access: "user",
      operationId: "listBooks",
      handler: (ctx) => {
        const q = ctx.url.searchParams;
        const page = parsePageRequest(q, isSortKey);
        const filter: ListFilter = {
          sort: oneOf(q, "sort", ["title", "author", "series", "added", "read"] as const) ?? "added",
        };
        const text = q.get("q")?.trim();
        if (text) {
          if (text.length > 200) throw problems.validation([{ path: "q", code: "invalid" }]);
          filter.q = text;
        }
        const visibility = oneOf(q, "visibility", ["library", "private", "shared"] as const);
        if (visibility) filter.visibility = visibility;
        const tier = oneOf(q, "tier", ["readable", "searchable", "full"] as const);
        if (tier) filter.tier = tier;
        const reading = oneOf(q, "reading", ["not-started", "reading", "finished"] as const);
        if (reading) filter.reading = reading;
        for (const k of ["contributorId", "profile", "language"] as const) {
          const v = q.get(k);
          if (v) {
            if (v.length > 100) throw problems.validation([{ path: k, code: "invalid" }]);
            filter[k] = v;
          }
        }
        return { status: 200, json: library.list(me(ctx), filter, page) };
      },
    },
    {
      method: "GET",
      path: "/api/v1/books/{bookId}",
      access: "user",
      operationId: "getBook",
      handler: (ctx) => ({ status: 200, json: library.view(ctx.params["bookId"]!, me(ctx)) }),
    },
    {
      // LIB-37: the owner moves their private book to the library (if members may add library books,
      // SRV-41). LIB-38: only an admin makes a library book private, while nobody else has data on it.
      method: "PUT",
      path: "/api/v1/books/{bookId}/visibility",
      access: "user",
      operationId: "setBookVisibility",
      handler: async (ctx) => {
        const visibility = (await object(ctx))["visibility"];
        const p = me(ctx);
        if (visibility !== "library" && visibility !== "private") {
          throw problems.validation([{ path: "visibility", code: "invalid" }]);
        }
        const bookId = ctx.params["bookId"]!;
        const book = db.prepare(`SELECT owner_user_id FROM books WHERE id = ?`).get(bookId) as {
          owner_user_id: string | null;
        };
        const at = d.clock.now().toISOString();
        transaction(db, () => {
          if (visibility === "library") {
            if (book.owner_user_id !== p.userId) throw notAllowed("Only the book's owner can move it to the library.");
            // A supervised reader's books stay on their personal shelf (LIB-37).
            if (p.role === "supervised") throw notAllowed("Supervised readers cannot add books to the library.");
            if (p.role !== "admin" && !d.settings.get("library.membersMayAdd"))
              throw notAllowed("On this instance only admins add books to the library.");
            // Only a private book moves: one on its owner's personal shelf alone, so no other shelf is lost.
            const onlyPersonal = db.prepare(`SELECT shelf_id FROM book_shelves WHERE book_id = ?`).all(bookId) as {
              shelf_id: string;
            }[];
            const personal = personalShelfId(db, p.userId);
            if (onlyPersonal.length !== 1 || onlyPersonal[0]!.shelf_id !== personal) {
              throw conflict("Only a private book can move to the library.");
            }
            db.prepare(`DELETE FROM book_shelves WHERE book_id = ?`).run(bookId);
            db.prepare(`INSERT INTO book_shelves (book_id, shelf_id, added_by, added_at) VALUES (?, ?, ?, ?)`).run(
              bookId,
              libraryShelfId(db),
              p.userId,
              at,
            );
          } else {
            if (p.role !== "admin") throw notAllowed("Only an admin can make a library book private.");
            if (!book.owner_user_id) throw conflict("The book has no owner to keep it.");
            const others = bookUserDataQueries.some(
              (sql) => db.prepare(sql).get(bookId, book.owner_user_id) !== undefined,
            );
            if (others) throw conflict("Other readers have reading state or notes on this book.");
            db.prepare(`DELETE FROM book_shelves WHERE book_id = ?`).run(bookId);
            db.prepare(`INSERT INTO book_shelves (book_id, shelf_id, added_by, added_at) VALUES (?, ?, ?, ?)`).run(
              bookId,
              personalShelfId(db, book.owner_user_id),
              p.userId,
              at,
            );
            d.accounts.audit(p.userId, "book.make-private", [bookId]);
          }
        });
        return { status: 200, json: library.view(bookId, p) };
      },
    },
    {
      method: "PATCH",
      path: "/api/v1/books/{bookId}/metadata",
      access: "user",
      operationId: "updateBookMetadata",
      handler: async (ctx) => ({
        status: 200,
        json: library.updateMetadata(ctx.params["bookId"]!, me(ctx), await ctx.body()),
      }),
    },
    {
      method: "PUT",
      path: "/api/v1/books/{bookId}/profile",
      access: "user",
      operationId: "updateBookProfile",
      handler: async (ctx) => ({
        status: 200,
        json: library.updateProfile(ctx.params["bookId"]!, me(ctx), await ctx.body()),
      }),
    },
    {
      method: "GET",
      path: "/api/v1/books/{bookId}/cover",
      access: "user",
      operationId: "getBookCover",
      handler: async (ctx) => {
        const size = (oneOf(ctx.url.searchParams, "size", ["small", "medium", "large"] as const) ??
          "medium") as CoverSize;
        const c = library.cover(ctx.params["bookId"]!, size);
        // Versioned URLs (the book's cover.url) never change content, so they can be cached for good.
        const cache = ctx.url.searchParams.has("v") ? "private, max-age=31536000, immutable" : "private, no-cache";
        if ("svg" in c) {
          return {
            status: 200,
            text: c.svg,
            headers: {
              "content-type": "image/svg+xml",
              "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
              "cache-control": cache,
              vary: "Cookie",
            },
          };
        }
        return sendFile(ctx, c.file, { "content-type": c.mediaType, "cache-control": cache, vary: "Cookie" });
      },
    },
    {
      method: "PUT",
      path: "/api/v1/books/{bookId}/cover",
      access: "user",
      operationId: "uploadBookCover",
      maxBodyBytes: COVER_MAX_BYTES,
      handler: async (ctx) => ({
        status: 200,
        json: await library.uploadCover(
          ctx.params["bookId"]!,
          me(ctx),
          await readRaw(ctx, COVER_MAX_BYTES),
          d.maxImagePixels,
        ),
      }),
    },
    {
      method: "PUT",
      path: "/api/v1/books/{bookId}/cover/choice",
      access: "user",
      operationId: "chooseBookCover",
      handler: async (ctx) => ({
        status: 200,
        json: await library.chooseCover(ctx.params["bookId"]!, me(ctx), (await object(ctx))["use"]),
      }),
    },
    {
      method: "GET",
      path: "/api/v1/books/{bookId}/deletion",
      access: "user",
      operationId: "getBookDeletion",
      handler: (ctx) => ({ status: 200, json: library.deletionPreview(ctx.params["bookId"]!, me(ctx)) }),
    },
    {
      method: "DELETE",
      path: "/api/v1/books/{bookId}",
      access: "user",
      operationId: "deleteBook",
      handler: async (ctx) => {
        const p = me(ctx);
        const bookId = ctx.params["bookId"]!;
        const owner = (
          db.prepare(`SELECT owner_user_id FROM books WHERE id = ?`).get(bookId) as { owner_user_id: string | null }
        ).owner_user_id;
        const r = await library.deleteBook(bookId, p);
        if (p.role === "admin" && owner !== p.userId) d.accounts.audit(p.userId, "book.delete", [bookId]);
        return { status: 200, json: r };
      },
    },
    {
      method: "GET",
      path: "/api/v1/books/{bookId}/source",
      access: "user",
      operationId: "downloadBookSource",
      handler: async (ctx) => {
        const s = library.source(ctx.params["bookId"]!, me(ctx));
        return sendFile(ctx, s.file, {
          "content-type": s.mediaType,
          "content-disposition": `attachment; filename="${s.fileName.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(s.fileName)}`,
          "cache-control": "private, no-store",
        });
      },
    },
    {
      method: "GET",
      path: "/api/v1/contributors",
      access: "user",
      operationId: "listContributors",
      handler: (ctx) => ({ status: 200, json: { items: library.contributors(me(ctx)) } }),
    },
    {
      method: "GET",
      path: "/api/v1/profiles",
      access: "user",
      operationId: "listProfiles",
      handler: () => ({
        status: 200,
        json: {
          items: listProfiles().map((p) => ({ id: p.id, label: p.label, facets: p.facets, policy: p.policy })),
        },
      }),
    },
    {
      method: "GET",
      path: "/api/v1/me/notices",
      access: "user",
      operationId: "listNotices",
      handler: (ctx) => ({ status: 200, json: { items: library.notices(me(ctx).userId) } }),
    },
    {
      method: "DELETE",
      path: "/api/v1/me/notices/{noticeId}",
      access: "user",
      operationId: "dismissNotice",
      handler: (ctx) => {
        library.dismissNotice(me(ctx).userId, ctx.params["noticeId"]!);
        return { status: 204 };
      },
    },

    // Administration (SRV-40 to SRV-42, LIB-30).
    {
      method: "PATCH",
      path: "/api/v1/admin/contributors/{contributorId}",
      access: "admin",
      operationId: "updateContributor",
      handler: async (ctx) => {
        const r = library.updateContributor(ctx.params["contributorId"]!, await ctx.body());
        d.accounts.audit(me(ctx).userId, "contributor.update", [r.after.id], r.before, r.after);
        return { status: 200, json: r.after };
      },
    },
    {
      method: "POST",
      path: "/api/v1/admin/contributors/{contributorId}/merge",
      access: "admin",
      operationId: "mergeContributor",
      handler: async (ctx) => {
        const from = ctx.params["contributorId"]!;
        const r = library.mergeContributor(from, (await object(ctx))["intoId"]);
        d.accounts.audit(me(ctx).userId, "contributor.merge", [from, r.id]);
        return { status: 200, json: r };
      },
    },
    {
      method: "GET",
      path: "/api/v1/admin/storage",
      access: "admin",
      operationId: "getStorage",
      handler: async () => ({ status: 200, json: await library.storage() }),
    },
    {
      // SRV-42: an admin deletes a private book for storage reasons; the owner gets a notice.
      method: "DELETE",
      path: "/api/v1/admin/private-books/{privateBookId}",
      access: "admin",
      operationId: "deletePrivateBook",
      handler: async (ctx) => {
        const id = ctx.params["privateBookId"]!;
        const ok = db
          .prepare(`SELECT 1 FROM books b WHERE b.id = ? AND b.status = 'ready' AND ${PRIVATE_SQL("b")}`)
          .get(id);
        if (!ok) throw new ProblemError(404, "book.not-found", "Book not found");
        const r = await library.deleteBook(id, me(ctx));
        d.accounts.audit(me(ctx).userId, "book.delete-private", [id]);
        return { status: 200, json: r };
      },
    },
    {
      method: "GET",
      path: "/api/v1/admin/library-settings",
      access: "admin",
      operationId: "getLibrarySettings",
      handler: () => ({ status: 200, json: settingsView() }),
    },
    {
      method: "PUT",
      path: "/api/v1/admin/library-settings",
      access: "admin",
      operationId: "updateLibrarySettings",
      handler: async (ctx) => {
        const b = await object(ctx);
        const before = settingsView();
        const bytes = (k: string): number | undefined => {
          const v = b[k];
          if (v === undefined) return undefined;
          if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
            throw problems.validation([{ path: k, code: "invalid" }]);
          return v;
        };
        for (const k of Object.keys(b))
          if (
            !["membersMayAdd", "aiCheck", "uploadLimitBytes", "privateQuotaBytes", "freeSpaceWarningBytes"].includes(k)
          )
            throw problems.validation([{ path: k, code: "unknown" }]);
        for (const k of ["membersMayAdd", "aiCheck"])
          if (b[k] !== undefined && typeof b[k] !== "boolean")
            throw problems.validation([{ path: k, code: "invalid" }]);
        const upload = bytes("uploadLimitBytes");
        if (upload !== undefined && upload !== 0 && upload < 1024)
          throw problems.validation(
            [{ path: "uploadLimitBytes", code: "invalid" }],
            "Use 0 for the configured limit, or at least 1 KiB.",
          );
        const quota = bytes("privateQuotaBytes");
        const warn = bytes("freeSpaceWarningBytes");
        const by = me(ctx).userId;
        transaction(db, () => {
          if (typeof b["membersMayAdd"] === "boolean") d.settings.set("library.membersMayAdd", b["membersMayAdd"], by);
          if (typeof b["aiCheck"] === "boolean") d.settings.set("library.aiCheck", b["aiCheck"], by);
          if (upload !== undefined) d.settings.set("library.uploadLimitBytes", upload, by);
          if (quota !== undefined) d.settings.set("library.privateQuotaBytes", quota, by);
          if (warn !== undefined) d.settings.set("storage.freeSpaceWarningBytes", warn, by);
          d.accounts.audit(by, "settings.library", [], before, settingsView());
        });
        return { status: 200, json: settingsView() };
      },
    },
    {
      method: "GET",
      path: "/api/v1/admin/sample-books",
      access: "admin",
      operationId: "listSampleBooks",
      handler: () => ({ status: 200, json: { items: d.samples.list() } }),
    },
    {
      method: "POST",
      path: "/api/v1/admin/sample-books",
      access: "admin",
      operationId: "importSampleBook",
      handler: async (ctx) => {
        const r = await d.samples.import((await object(ctx))["id"], me(ctx).userId);
        d.accounts.audit(me(ctx).userId, "book.sample-import", [r.bookId]);
        return { status: 201, json: r };
      },
    },
  ];
}

const notAllowed = (detail: string): ProblemError =>
  new ProblemError(403, "book.visibility-not-allowed", "Not allowed", detail);
const conflict = (detail: string): ProblemError =>
  new ProblemError(409, "book.visibility-conflict", "The book's visibility cannot change", detail);
