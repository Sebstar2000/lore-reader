// SPDX-License-Identifier: AGPL-3.0-only
// Notes on books a reader can no longer open (NOTE-40): the book and reader pages send them to /notes/{id}.
import type { RequestEvent } from "@sveltejs/kit";
import type { BookNotebook } from "../notebook/store.svelte.ts";
import { api } from "./api.ts";

/** Where the book and reader pages go for a book that is gone, when the reader has notes on it. */
export async function unavailableNotes(event: RequestEvent, bookId: string): Promise<string | null> {
  const r = await api<BookNotebook>(
    event,
    "GET",
    `/api/v1/annotations?bookId=${encodeURIComponent(bookId)}&kind=bookmark`,
  );
  return r.ok && r.data.counts.total > 0 && !r.data.book.available ? `/notes/${encodeURIComponent(bookId)}` : null;
}
