// SPDX-License-Identifier: AGPL-3.0-only
// Books on shelves (LIB-36 to LIB-38, SRV-37). Only what the shelf model needs: listing the books a user
// can access, reading one, and moving a book between the library and its owner's personal shelf. Import
// (M04) and the library views (M05) add the rest of the book record and its routes.
//
// Every route here with `{bookId}` is checked by the HTTP pipeline's access rule before it runs.
import type { DatabaseSync } from "node:sqlite";
import { accessibleBookSql, bookUserDataQueries } from "../access/books.ts";
import { libraryShelfId, personalShelfId } from "../accounts/users.ts";
import { transaction } from "../db/database.ts";
import type { Clock } from "../determinism.ts";
import { pageOf, parsePageRequest } from "../http/pagination.ts";
import { ProblemError, problems } from "../http/problem.ts";
import type { RouteDef } from "../http/router.ts";
import { me } from "./accounts.ts";

export interface BookView {
  id: string;
  title: string | null;
  language: string | null;
  /** The content version readers get by default (null for a book with no text yet). */
  contentVersion: string | null;
  createdAt: string;
  ownedByMe: boolean;
  /** Only on its owner's personal shelf (LIB-36). */
  private: boolean;
  /** The shelves the book is on that the user is a member of. */
  shelves: { id: string; kind: "library" | "personal" | "shared"; name: string }[];
}

function view(db: DatabaseSync, userId: string, b: BookRow): BookView {
  const all = db
    .prepare(
      `SELECT s.id, s.kind, s.name, EXISTS (SELECT 1 FROM shelf_memberships m WHERE m.shelf_id = s.id AND m.user_id = ?) AS member
       FROM book_shelves bs JOIN shelves s ON s.id = bs.shelf_id WHERE bs.book_id = ? ORDER BY s.kind, s.id`,
    )
    .all(userId, b.id) as { id: string; kind: BookView["shelves"][number]["kind"]; name: string; member: number }[];
  const isPrivate = all.length > 0 && all.every((s) => s.kind === "personal");
  return {
    id: b.id,
    title: b.title,
    language: b.language,
    contentVersion: b.current_content_version,
    createdAt: b.created_at,
    ownedByMe: b.owner_user_id === userId,
    private: isPrivate,
    shelves: all.filter((s) => s.member === 1).map(({ id, kind, name }) => ({ id, kind, name })),
  };
}

interface BookRow {
  id: string;
  owner_user_id: string | null;
  created_at: string;
  title: string | null;
  language: string | null;
  current_content_version: string | null;
}

const COLUMNS = `b.id, b.owner_user_id, b.created_at, b.title, b.language, b.current_content_version`;

export function bookRoutes(d: { db: DatabaseSync; clock: Clock }): RouteDef[] {
  const { db } = d;
  return [
    {
      method: "GET",
      path: "/api/v1/books",
      access: "user",
      operationId: "listBooks",
      handler: (ctx) => {
        const userId = me(ctx).userId;
        const req = parsePageRequest(ctx.url.searchParams, (v): v is string => typeof v === "string");
        const rows = db
          .prepare(
            `SELECT ${COLUMNS} FROM books b WHERE b.status = 'ready' AND ${accessibleBookSql("b")} ORDER BY b.id DESC`,
          )
          .all(userId, userId) as unknown as BookRow[];
        const page = pageOf(rows, req, (b) => b.id);
        return {
          status: 200,
          json: { items: page.items.map((b) => view(db, userId, b)), nextCursor: page.nextCursor },
        };
      },
    },
    {
      method: "GET",
      path: "/api/v1/books/{bookId}",
      access: "user",
      operationId: "getBook",
      handler: (ctx) => {
        const b = db
          .prepare(`SELECT ${COLUMNS} FROM books b WHERE b.id = ?`)
          .get(ctx.params["bookId"]!) as unknown as BookRow;
        return { status: 200, json: view(db, me(ctx).userId, b) };
      },
    },
    {
      // LIB-37: the owner moves their private book to the library. LIB-38: only an admin makes a library
      // book private again, and only while no other user has reading state or user data on it.
      method: "PUT",
      path: "/api/v1/books/{bookId}/visibility",
      access: "user",
      operationId: "setBookVisibility",
      handler: async (ctx) => {
        const p = me(ctx);
        const body = (await ctx.body()) as { visibility?: unknown } | undefined;
        const visibility = body?.visibility;
        if (visibility !== "library" && visibility !== "private") {
          throw problems.validation([{ path: "visibility", code: "invalid" }]);
        }
        const bookId = ctx.params["bookId"]!;
        const book = db.prepare(`SELECT ${COLUMNS} FROM books b WHERE b.id = ?`).get(bookId) as unknown as BookRow;
        const at = d.clock.now().toISOString();
        transaction(db, () => {
          if (visibility === "library") {
            if (book.owner_user_id !== p.userId) throw notAllowed("Only the book's owner can move it to the library.");
            // Only a private book moves: one on its owner's personal shelf alone, so no other shelf is lost.
            // SRV-41's "members may add books to the library" setting joins this check at M05.
            const onlyPersonal = db.prepare(`SELECT shelf_id FROM book_shelves WHERE book_id = ?`).all(bookId) as {
              shelf_id: string;
            }[];
            const personal = personalShelfId(db, p.userId);
            if (onlyPersonal.length !== 1 || onlyPersonal[0]!.shelf_id !== personal) {
              throw conflictLibrary();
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
          }
        });
        return { status: 200, json: view(db, p.userId, book) };
      },
    },
  ];
}

const notAllowed = (detail: string): ProblemError =>
  new ProblemError(403, "book.visibility-not-allowed", "Not allowed", detail);
const conflict = (detail: string): ProblemError =>
  new ProblemError(409, "book.visibility-conflict", "The book's visibility cannot change", detail);
const conflictLibrary = (): ProblemError => conflict("Only a private book can move to the library.");
