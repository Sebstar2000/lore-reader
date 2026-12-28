// SPDX-License-Identifier: AGPL-3.0-only
// Content and voice policy for the whole library (WEB-48, SRV-43 to SRV-46), and the books that can each be
// made stricter. The form sends every switch it shows, so an unticked box is a decision too.
import { error, fail } from "@sveltejs/kit";
import { problemMessage } from "#lib/problem.ts";
import { api } from "#lib/server/api.ts";
import type { Book, ContentPolicy } from "#lib/types.ts";
import type { Actions, PageServerLoad } from "./$types";

const maxBooks = 200;

export const load: PageServerLoad = async (event) => {
  const policy = await api<ContentPolicy>(event, "GET", "/api/v1/admin/policy");
  if (!policy.ok) error(policy.status, problemMessage(policy.problem));
  const books: { id: string; title: string; language: string | null }[] = [];
  let cursor: string | null = null;
  do {
    const q: string = `/api/v1/books?sort=title&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const r = await api<{ items: Book[]; nextCursor: string | null }>(event, "GET", q);
    if (!r.ok) error(r.status, problemMessage(r.problem));
    books.push(...r.data.items.map((b) => ({ id: b.id, title: b.title, language: b.language })));
    cursor = r.data.nextCursor;
  } while (cursor && books.length < maxBooks);
  return { policy: policy.data, books, truncated: cursor !== null };
};

export const actions: Actions = {
  default: async (event) => {
    const f = await event.request.formData();
    const list = (k: string): string[] => f.getAll(k).filter((x): x is string => typeof x === "string");
    const crisis = f.get("crisisResources");
    const r = await api(event, "PUT", "/api/v1/admin/policy", {
      disabledIdentities: list("identity"),
      disabledStances: list("stance"),
      disabledProfiles: list("profile"),
      livingFirstPerson: f.get("livingFirstPerson") === "on",
      outsideKnowledge: f.get("outsideKnowledge") === "on",
      outsideInArguments: f.get("outsideInArguments") === "on",
      outsideInExplanations: f.get("outsideInExplanations") === "on",
      crisisResources: typeof crisis === "string" ? crisis : "",
    });
    return r.ok ? { saved: true } : fail(r.status, { message: problemMessage(r.problem) });
  },
};
