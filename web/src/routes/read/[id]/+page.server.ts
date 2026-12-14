// SPDX-License-Identifier: AGPL-3.0-only
// The reader (WEB-18): the book, its text manifest and the reader's state are read on the server, so the
// chrome and the table of contents render before scripts run (WEB-O3); the engine renders the text in the
// browser. The reading state comes from the sync protocol (M08): it says where to reopen and what is read.
import { error, redirect } from "@sveltejs/kit";
import { unavailableNotes } from "#lib/server/notes.ts";
import { api } from "#lib/server/api.ts";
import { problemMessage } from "#lib/problem.ts";
import type { TextManifest } from "#lib/reader/host.ts";
import type { ReadingState } from "#lib/reader/progress.ts";
import type { Book } from "#lib/types.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const user = event.locals.user;
  if (!user) redirect(303, `/sign-in?next=${encodeURIComponent(event.url.pathname + event.url.search)}`);
  const id = encodeURIComponent(event.params.id);
  const [book, manifest, reading] = await Promise.all([
    api<Book>(event, "GET", `/api/v1/books/${id}`),
    api<TextManifest>(event, "GET", `/api/v1/books/${id}/text`),
    api<ReadingState>(event, "GET", `/api/v1/books/${id}/reading?expectedOwner=${encodeURIComponent(user.id)}`),
  ]);
  if (!book.ok) {
    // A book the reader can no longer open: their notes on it are kept and shown (NOTE-40).
    const notes = book.status === 404 ? await unavailableNotes(event, event.params.id) : null;
    if (notes) redirect(303, notes);
    error(book.status === 404 ? 404 : book.status, problemMessage(book.problem));
  }
  if (!manifest.ok) error(manifest.status === 404 ? 404 : manifest.status, problemMessage(manifest.problem));
  if (!reading.ok) error(reading.status === 404 ? 404 : reading.status, problemMessage(reading.problem));
  return { book: book.data, manifest: manifest.data, reading: reading.data, ownerId: user.id };
};
