// SPDX-License-Identifier: AGPL-3.0-only
// The book access rule (SRV-37, P2, data model §3): the one function that says whether a user can see a
// book. A user can access a book they own, or a book on a shelf they are a member of (the library shelf,
// their personal shelf, or a shared shelf granted to them). Library queries filter with the same SQL
// (`accessibleBookSql`), so a list and a single read can never disagree.
//
// Every route whose path has a `{bookId}` parameter is checked by the HTTP pipeline before its handler
// runs, and answers 404 for a book the user cannot access, exactly as for a book that does not exist. A
// deleted book (M05) is accessible to nobody through the API.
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
    db
      .prepare(`SELECT 1 FROM books b WHERE b.id = ? AND b.status = 'ready' AND ${accessibleBookSql("b")}`)
      .get(bookId, userId, userId) !== undefined
  );
}

/**
 * Queries that find another user's reading state or user data on a book (LIB-38): each takes the book id
 * and the owner's id, and returns a row when someone other than the owner has data on the book. The
 * areas that own such records add theirs here. Every synced record type shares one table (M08), so one
 * query covers reading state, passes and, from M09, annotations.
 */
export const bookUserDataQueries: string[] = [
  // Synced user records on the book (M08: reading state and passes; M09 adds annotations to the same table).
  // Preferences are settings, not user data about the book.
  `SELECT 1 FROM sync_records WHERE book_id = ? AND owner_id <> ? AND deleted = 0 AND type <> 'preferences' LIMIT 1`,
  // Conversations about the book (M14).
  `SELECT 1 FROM conversation_books b JOIN conversations c ON c.id = b.conversation_id
     WHERE b.book_id = ? AND c.owner_user_id <> ? AND c.deleted_at IS NULL LIMIT 1`,
];

/**
 * Queries that list the users with reading state or user data on a book (LIB-39 counts them before a
 * delete): each takes the book id and returns rows with a `user_id`. Registered by the same areas.
 */
export const bookUserListQueries: string[] = [
  `SELECT DISTINCT owner_id AS user_id FROM sync_records WHERE book_id = ? AND deleted = 0 AND type <> 'preferences'`,
  `SELECT DISTINCT c.owner_user_id AS user_id FROM conversation_books b JOIN conversations c ON c.id = b.conversation_id
     WHERE b.book_id = ? AND c.deleted_at IS NULL`,
];

export function bookUsersWithData(db: DatabaseSync, bookId: string): Set<string> {
  const out = new Set<string>();
  for (const sql of bookUserListQueries) {
    for (const r of db.prepare(sql).all(bookId) as { user_id: string }[]) out.add(r.user_id);
  }
  return out;
}

export const bookNotFound = (): ProblemError => new ProblemError(404, "book.not-found", "Book not found");
