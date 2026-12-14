// SPDX-License-Identifier: AGPL-3.0-only
// Storage (SRV-40, SRV-42): totals, free disk space, per-book use and private-book totals per reader.
// Private books show only "Private book" and their owner; an admin can delete one after a confirm step.
import { error, fail, redirect } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { problemMessage } from "#lib/problem.ts";
import type { Actions, PageServerLoad } from "./$types";

interface StorageBook {
  bookId: string;
  title: string | null;
  private: boolean;
  owner: { id: string; displayName: string } | null;
  totalBytes: number;
}

interface Storage {
  totalBytes: number;
  databaseBytes: number;
  freeBytes: number;
  diskBytes: number;
  warningBelowBytes: number;
  lowSpace: boolean;
  books: StorageBook[];
  users: { id: string; displayName: string; privateBooks: number; privateBytes: number }[];
}

const idPattern = /^[A-Za-z0-9-]+$/;

export const load: PageServerLoad = async (event) => {
  const r = await api<Storage>(event, "GET", "/api/v1/admin/storage");
  if (!r.ok) error(r.status, problemMessage(r.problem));
  const confirm = event.url.searchParams.get("delete");
  const confirming =
    confirm && idPattern.test(confirm) ? r.data.books.find((b) => b.private && b.bookId === confirm) : undefined;
  return { storage: r.data, confirming: confirming ?? null };
};

export const actions: Actions = {
  deletePrivate: async (event) => {
    const id = (await event.request.formData()).get("id");
    if (typeof id !== "string" || !idPattern.test(id)) return fail(400, { message: "" });
    const r = await api(event, "DELETE", `/api/v1/admin/private-books/${id}`);
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem) });
    redirect(303, "/admin/storage");
  },
};
