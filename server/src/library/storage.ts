// SPDX-License-Identifier: AGPL-3.0-only
// Storage use per book, per user's private books and in total (SRV-40), and the private-book quota
// (SRV-41). Sizes are measured from the stored files and the canonical text rows; audio and embeddings
// join with the milestones that store them (M10, M26).
import { statSync } from "node:fs";
import { statfs } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

export interface BookStorage {
  bookId: string;
  ownerUserId: string | null;
  private: boolean;
  sourceBytes: number;
  textBytes: number;
  assetBytes: number;
  coverBytes: number;
  audioBytes: number;
  embeddingBytes: number;
  totalBytes: number;
}

function fileSize(dataDir: string, rel: string): number {
  try {
    return statSync(path.join(dataDir, rel)).size;
  } catch {
    return 0;
  }
}

/**
 * True when a book is on no library or shared shelf (LIB-36): only on its owner's personal shelf, or, to
 * be safe for P2, on no shelf at all.
 */
export const PRIVATE_SQL = (alias: string): string =>
  `(NOT EXISTS (
     SELECT 1 FROM book_shelves x JOIN shelves s ON s.id = x.shelf_id WHERE x.book_id = ${alias}.id AND s.kind <> 'personal'))`;

export function bookStorage(db: DatabaseSync, dataDir: string, where = "1 = 1", ...params: string[]): BookStorage[] {
  const books = db
    .prepare(
      `SELECT b.id, b.owner_user_id, ${PRIVATE_SQL("b")} AS private FROM books b WHERE b.status = 'ready' AND ${where}`,
    )
    .all(...params) as { id: string; owner_user_id: string | null; private: number }[];
  return books.map((b) => {
    const sources = db.prepare(`SELECT DISTINCT source_file FROM content_versions WHERE book_id = ?`).all(b.id) as {
      source_file: string;
    }[];
    const sourceBytes = sources.reduce((n, s) => n + fileSize(dataDir, s.source_file), 0);
    const text = db
      .prepare(
        `SELECT COALESCE(SUM(length(CAST(text AS BLOB)) + length(marks) + length(attrs)), 0) AS n FROM blocks WHERE book_id = ?`,
      )
      .get(b.id) as { n: number };
    const assets = db.prepare(`SELECT COALESCE(SUM(size), 0) AS n FROM assets WHERE book_id = ?`).get(b.id) as {
      n: number;
    };
    const covers = db.prepare(`SELECT COALESCE(SUM(bytes), 0) AS n FROM book_covers WHERE book_id = ?`).get(b.id) as {
      n: number;
    };
    const total = sourceBytes + text.n + assets.n + covers.n;
    return {
      bookId: b.id,
      ownerUserId: b.owner_user_id,
      private: b.private === 1,
      sourceBytes,
      textBytes: text.n,
      assetBytes: assets.n,
      coverBytes: covers.n,
      audioBytes: 0,
      embeddingBytes: 0,
      totalBytes: total,
    };
  });
}

/** Bytes a user's private books use, for the quota (SRV-41). */
export function privateBytes(db: DatabaseSync, dataDir: string, userId: string): number {
  return bookStorage(db, dataDir, `b.owner_user_id = ? AND ${PRIVATE_SQL("b")}`, userId).reduce(
    (n, b) => n + b.totalBytes,
    0,
  );
}

/** A disk's usual block. A network disk may report its transfer size instead, so a larger one is capped. */
export const BLOCK_BYTES = 4096;
const MAX_BLOCK_BYTES = 64 * 1024;

export async function diskSpace(dir: string): Promise<{ freeBytes: number; diskBytes: number; blockBytes: number }> {
  const s = await statfs(dir);
  return {
    freeBytes: s.bavail * s.bsize,
    diskBytes: s.blocks * s.bsize,
    blockBytes: Math.min(MAX_BLOCK_BYTES, Math.max(BLOCK_BYTES, s.bsize)),
  };
}
