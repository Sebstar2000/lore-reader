// SPDX-License-Identifier: AGPL-3.0-only
// One book's content and voice policy (WEB-48, SRV-43, SRV-44). The people in a book can spoil it, and an
// admin is usually a reader too, so they are asked for only after the warning is clicked through, for this
// book and this visit; until then the page does not even say whether there are any.
import { error, fail, type RequestEvent } from "@sveltejs/kit";
import { messages } from "#lib/messages.ts";
import { problemMessage } from "#lib/problem.ts";
import { api } from "#lib/server/api.ts";
import type { BookPolicy, ContentPolicy, PolicyContributor, PolicyPerson } from "#lib/types.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const base = `/api/v1/admin/books/${encodeURIComponent(event.params.bookId)}`;
  const [library, book] = await Promise.all([
    api<ContentPolicy>(event, "GET", "/api/v1/admin/policy"),
    api<BookPolicy>(event, "GET", `${base}/policy`),
  ]);
  if (!library.ok) error(library.status, problemMessage(library.problem));
  if (!book.ok) error(book.status, problemMessage(book.problem));
  return { library: library.data, book: book.data };
};

/** The people in a book, asked for only by a form post, so no address, bookmark or reload shows them. */
async function revealPeople(
  event: RequestEvent,
  bookId: string,
): Promise<{ people: PolicyPerson[]; contributors: PolicyContributor[] }> {
  const r = await api<{ contributors: PolicyContributor[]; people: PolicyPerson[] }>(
    event,
    "GET",
    `/api/v1/admin/books/${encodeURIComponent(bookId)}/people?reveal=true`,
  );
  if (!r.ok) error(r.status, problemMessage(r.problem));
  return r.data;
}

const idOf = (v: FormDataEntryValue | null): string | null =>
  typeof v === "string" && /^[A-Za-z0-9_.:-]{1,200}$/.test(v) ? v : null;

export const actions: Actions = {
  save: async (event) => {
    const f = await event.request.formData();
    const list = (k: string): string[] => f.getAll(k).filter((x): x is string => typeof x === "string");
    const r = await api(event, "PUT", `/api/v1/admin/books/${encodeURIComponent(event.params.bookId)}/policy`, {
      profileDisabled: f.get("profileDisabled") === "on",
      disabledIdentities: list("identity"),
      disabledStances: list("stance"),
      livingFirstPersonOff: f.get("livingFirstPersonOff") === "on",
      accusedEnabled: f.get("accusedEnabled") === "on",
      perpetratorEnabled: f.get("perpetratorEnabled") === "on",
    });
    return r.ok ? { saved: true } : fail(r.status, { message: problemMessage(r.problem) });
  },
  reveal: (event) => revealPeople(event, event.params.bookId),
  classify: async (event) => {
    const f = await event.request.formData();
    const person = idOf(f.get("person"));
    const contributor = idOf(f.get("contributor"));
    if (!person && !contributor) return fail(400, { message: messages.fieldErrors["invalid"]! });
    const path = contributor
      ? `/api/v1/admin/contributors/${encodeURIComponent(contributor)}/classification`
      : `/api/v1/admin/books/${encodeURIComponent(event.params.bookId)}/people/${encodeURIComponent(person!)}`;
    const r = await api(event, "PUT", path, {
      realPerson: f.get("realPerson"),
      policyRole: f.get("policyRole") || null,
    });
    // The warning was already clicked through on this page, so the list stays open, refused or saved.
    const shown = await revealPeople(event, event.params.bookId);
    if (r.ok) return { saved: true, ...shown };
    const invented = r.problem.fields?.some((x) => x.code === "needs-real-person");
    return fail(r.status, { message: invented ? messages.policyInvented : problemMessage(r.problem), ...shown });
  },
};
