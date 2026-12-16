// SPDX-License-Identifier: AGPL-3.0-only
// The library (WEB-12 to WEB-14): the books the reader can open, with search, filters, sort and a grid or
// list view remembered per user (in a cookie named for the user, so it follows them on this device), and a
// "continue reading" row from the reader's own reading state (M08). Collections join with M23.
import { fail } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import type { Book, Notice, Page } from "#lib/types.ts";
import type { Actions, PageServerLoad } from "./$types";

const filterNames = [
  "q",
  "sort",
  "visibility",
  "reading",
  "profile",
  "language",
  "contributorId",
  "tier",
  "cursor",
] as const;

interface Contributor {
  id: string;
  name: string;
  sortName: string;
  books: number;
}

const viewCookie = (userId: string): string => `lore_view_${userId.replace(/[^A-Za-z0-9_-]/g, "")}`;

export const load: PageServerLoad = async (event) => {
  const user = event.locals.user!;
  const params = new URLSearchParams();
  const filters: Record<string, string> = {};
  for (const name of filterNames) {
    const v = event.url.searchParams.get(name)?.trim();
    if (v) {
      params.set(name, v);
      if (name !== "cursor") filters[name] = v;
    }
  }
  // The "continue reading" row (WEB-14): books in progress, last read first, on the unfiltered first page.
  const unfiltered = [...params.keys()].length === 0;
  const [books, contributors, profiles, notices, reading] = await Promise.all([
    api<Page<Book>>(event, "GET", `/api/v1/books?${params}`),
    api<{ items: Contributor[] }>(event, "GET", "/api/v1/contributors"),
    api<{ items: { id: string; label: string }[] }>(event, "GET", "/api/v1/profiles"),
    api<{ items: Notice[] }>(event, "GET", "/api/v1/me/notices"),
    unfiltered ? api<Page<Book>>(event, "GET", "/api/v1/books?reading=reading&sort=read&limit=6") : null,
  ]);
  const view: "grid" | "list" = event.cookies.get(viewCookie(user.id)) === "list" ? "list" : "grid";
  const next = new URLSearchParams(params);
  if (books.ok && books.data.nextCursor) next.set("cursor", books.data.nextCursor);
  return {
    books: books.ok ? books.data.items : [],
    error: books.ok ? null : books.problem,
    more: books.ok && books.data.nextCursor ? `/?${next}` : null,
    filters,
    filtered: Object.keys(filters).length > 0,
    contributors: contributors.ok ? contributors.data.items : [],
    profiles: profiles.ok ? profiles.data.items : [],
    notices: notices.ok ? notices.data.items : [],
    continueReading: reading?.ok ? reading.data.items : [],
    view,
  };
};

export const actions: Actions = {
  view: async (event) => {
    const user = event.locals.user!;
    const v = (await event.request.formData()).get("view");
    if (v !== "grid" && v !== "list") return fail(400);
    event.cookies.set(viewCookie(user.id), v, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: event.url.protocol === "https:",
      maxAge: 60 * 60 * 24 * 365,
    });
    return { view: v };
  },
  dismiss: async (event) => {
    const id = (await event.request.formData()).get("id");
    if (typeof id !== "string" || !/^[A-Za-z0-9-]+$/.test(id)) return fail(400);
    await api(event, "DELETE", `/api/v1/me/notices/${id}`);
    return { dismissed: id };
  },
};
