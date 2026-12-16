// SPDX-License-Identifier: AGPL-3.0-only
// The reader (WEB-18): the book and its text manifest are read on the server, so the chrome and the table of
// contents render before scripts run (WEB-O3); the engine renders the text in the browser.
import { error } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { problemMessage } from "#lib/problem.ts";
import type { TextManifest } from "#lib/reader/host.ts";
import type { Book } from "#lib/types.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const id = encodeURIComponent(event.params.id);
  const [book, manifest] = await Promise.all([
    api<Book>(event, "GET", `/api/v1/books/${id}`),
    api<TextManifest>(event, "GET", `/api/v1/books/${id}/text`),
  ]);
  if (!book.ok) error(book.status === 404 ? 404 : book.status, problemMessage(book.problem));
  if (!manifest.ok) error(manifest.status === 404 ? 404 : manifest.status, problemMessage(manifest.problem));
  return { book: book.data, manifest: manifest.data };
};
