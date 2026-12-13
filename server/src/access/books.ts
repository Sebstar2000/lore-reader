// SPDX-License-Identifier: AGPL-3.0-only
// The book access rule (SRV-37, P2, data model §3): the one function that says whether a user can see a
// book. A user can access a book they own, or a book on a shelf they are a member of (the library shelf,
// their personal shelf, or a shared shelf granted to them). Library queries filter with the same SQL
// (`accessibleBookSql`), so a list and a single read can never disagree.
//
// Every route whose path has a `{bookId}` parameter is checked by the HTTP pipeline before its handler
// runs, and answers 404 for a book the user cannot access, exactly as for a book that does not exist.
import type { DatabaseSync } from "node:sqlite";
import { ProblemError } from "../http/problem.ts";

/**
 * SQL condition, true when the book `<alias>.id` is accessible to the user bound twice as `?`.
 * Bind the user id for both placeholders, in order.
 */
export function accessibleBookSql(alias: string): string {
  return `(${alias}.owner_user_id = ? OR EXISTS (
    SELECT 1 FROM book_shelves bs JOIN shelf_memberships sm ON sm.shelf_id = bs.shelf_id
    WHERE bs.book_id = ${alias}.id AND sm.user_id = ?))`;
}

export function canAccess(db: DatabaseSync, userId: string, bookId: string): boolean {
  return (
    db.prepare(`SELECT 1 FROM books b WHERE b.id = ? AND ${accessibleBookSql("b")}`).get(bookId, userId, userId) !==
    undefined
  );
}

/**
 * Queries that find another user's reading state or user data on a book (LIB-38): each takes the book id
 * and the owner's id, and returns a row when someone other than the owner has data on the book. The
 * areas that own such records add theirs here (reading state at M08, annotations at M09); until then no
 * user data exists.
 */
export const bookUserDataQueries: readonly string[] = [];

export const bookNotFound = (): ProblemError => new ProblemError(404, "book.not-found", "Book not found");
