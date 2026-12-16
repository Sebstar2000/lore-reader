// SPDX-License-Identifier: AGPL-3.0-only
// A reader's notes on a book they can no longer open (NOTE-40): deleted, or no longer shared with them.
// Their highlights, notes and bookmarks are kept and shown as "book unavailable" with the stored quotes,
// and they can still edit, delete and export them. The book and reader pages send them here.
import { error, redirect } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import type { BookNotebook } from "#lib/notebook/store.svelte.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const user = event.locals.user;
  if (!user) redirect(303, `/sign-in?next=${encodeURIComponent(event.url.pathname)}`);
  const id = encodeURIComponent(event.params.id);
  const notes = await api<BookNotebook>(event, "GET", `/api/v1/annotations?bookId=${id}`);
  if (!notes.ok || notes.data.counts.total === 0) error(404, "Not found");
  // A book the reader can open has its own page, with the notebook in the reader.
  if (notes.data.book.available) redirect(303, `/books/${id}`);
  return { notebook: notes.data, ownerId: user.id };
};
