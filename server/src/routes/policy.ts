// SPDX-License-Identifier: AGPL-3.0-only
// Content and voice policy for admins (server-and-admin §4.9, SRV-43 to SRV-46, WEB-48): the library's
// policy, each book's stricter one, and who is a real person. Every change is audited and holds from the
// next turn of every open conversation, because conversation reads the policy on each turn.
//
// A book's people and their roles can spoil it, and an admin is usually a reader too (review A12). So no
// answer here names or counts them unless the request says `reveal=true`, which the admin page sends only
// after its warning is clicked through for that book. A private book of another user answers as missing.
import type { DatabaseSync } from "node:sqlite";
import type { Accounts } from "../accounts/service.ts";
import { transaction } from "../db/database.ts";
import { ProblemError, problems } from "../http/problem.ts";
import type { RequestContext, RouteDef } from "../http/router.ts";
import { listProfiles } from "../library/profiles.ts";
import {
  type BookPolicy,
  type Classification,
  type ContentPolicy,
  contradictory,
  type LibraryPolicy,
  policyRoles,
  realPersonKinds,
  switchableIdentities,
  switchableStances,
} from "../policy/policy.ts";
import type { Settings } from "../settings.ts";
import { bookNotFound, canAccess } from "../access/books.ts";
import { me } from "./accounts.ts";

/** One person in a book as the admin's list shows them. */
export interface PolicyPerson extends Classification {
  id: string;
  name: string;
  kind: string;
  source: "admin" | "default";
}

const maxCrisisChars = 2000;

async function object(ctx: RequestContext): Promise<Record<string, unknown>> {
  const b = await ctx.body();
  if (typeof b !== "object" || b === null || Array.isArray(b))
    throw problems.validation([], "The body must be a JSON object.");
  return b as Record<string, unknown>;
}

function only(b: Record<string, unknown>, allowed: readonly string[]): void {
  for (const k of Object.keys(b)) if (!allowed.includes(k)) throw problems.validation([{ path: k, code: "unknown" }]);
}

/** The named booleans that are present, checked. */
function flags<K extends string>(b: Record<string, unknown>, keys: readonly K[]): Partial<Record<K, boolean>> {
  const out: Partial<Record<K, boolean>> = {};
  for (const k of keys) {
    if (b[k] === undefined) continue;
    if (typeof b[k] !== "boolean") throw problems.validation([{ path: k, code: "invalid" }]);
    out[k] = b[k];
  }
  return out;
}

/** The named lists that are present, each holding only known ids. */
function lists<K extends string>(
  b: Record<string, unknown>,
  known: Record<K, readonly string[]>,
): Partial<Record<K, string[]>> {
  const out: Partial<Record<K, string[]>> = {};
  for (const [k, allowed] of Object.entries(known) as [K, readonly string[]][]) {
    const v = b[k];
    if (v === undefined) continue;
    if (!Array.isArray(v) || v.some((x) => !allowed.includes(x as string)))
      throw problems.validation([{ path: k, code: "invalid" }]);
    out[k] = [...new Set(v as string[])].sort();
  }
  return out;
}

function classification(b: Record<string, unknown>): Classification {
  only(b, ["realPerson", "policyRole"]);
  const realPerson = b["realPerson"];
  const policyRole = b["policyRole"] ?? null;
  if (!(realPersonKinds as readonly unknown[]).includes(realPerson))
    throw problems.validation([{ path: "realPerson", code: "invalid" }]);
  if (policyRole !== null && !(policyRoles as readonly unknown[]).includes(policyRole))
    throw problems.validation([{ path: "policyRole", code: "invalid" }]);
  const c = {
    realPerson: realPerson as Classification["realPerson"],
    policyRole: policyRole as Classification["policyRole"],
  };
  if (contradictory(c))
    throw problems.validation(
      [{ path: "policyRole", code: "needs-real-person" }],
      "Someone invented has no such role.",
    );
  return c;
}

/** A list of a book's people waits until the admin has clicked through its warning (SRV-44, WEB-48). */
export function spoilersRevealed(ctx: RequestContext): void {
  if (ctx.url.searchParams.get("reveal") !== "true")
    throw new ProblemError(
      409,
      "policy.spoilers",
      "This list can spoil the book",
      "It names the people in the whole book and what becomes of them. Ask for it with reveal=true.",
    );
}

export function policyRoutes(d: {
  db: DatabaseSync;
  policy: ContentPolicy;
  settings: Settings;
  accounts: Accounts;
  /** Everyone in a book who can carry a classification, whatever the reader has read (admin only). */
  people: (bookId: string) => PolicyPerson[];
  /** A book's entity classifications changed: what is served from them is rebuilt. */
  onPeopleChanged: (bookId: string) => void;
}): RouteDef[] {
  const { policy, settings } = d;
  const book = (ctx: RequestContext): string => {
    // A private book of another user answers as a missing one, to an admin too (P2).
    const id = ctx.params["policyBookId"]!;
    if (!canAccess(d.db, me(ctx).userId, id)) throw bookNotFound();
    return id;
  };
  const listKeys = { disabledIdentities: switchableIdentities, disabledStances: switchableStances };

  const libraryView = () => ({
    ...policy.library(),
    outsideKnowledge: settings.get("conversation.outsideKnowledge"),
    outsideInArguments: settings.get("conversation.outsideInArguments"),
    outsideInExplanations: settings.get("conversation.outsideInExplanations"),
    crisisResources: settings.get("safety.crisisResources"),
    options: {
      profiles: listProfiles().map((p) => ({ id: p.id, label: p.label })),
      identities: [...switchableIdentities],
      stances: [...switchableStances],
    },
  });
  const bookView = (bookId: string) => {
    const b = d.db
      .prepare(`SELECT b.title, p.profile_id FROM books b LEFT JOIN book_profiles p ON p.book_id = b.id WHERE b.id = ?`)
      .get(bookId) as { title: string | null; profile_id: string | null };
    const { crisisResources: _c, bookId: _b, ...effective } = policy.effective(bookId);
    void [_c, _b];
    return { bookId, title: b.title ?? "", profileId: b.profile_id, policy: policy.book(bookId), effective };
  };
  return [
    {
      method: "GET",
      path: "/api/v1/admin/policy",
      access: "admin",
      operationId: "getContentPolicy",
      handler: () => ({ status: 200, json: libraryView() }),
    },
    {
      method: "PUT",
      path: "/api/v1/admin/policy",
      access: "admin",
      operationId: "updateContentPolicy",
      handler: async (ctx) => {
        const b = await object(ctx);
        const switches = [
          "livingFirstPerson",
          "outsideKnowledge",
          "outsideInArguments",
          "outsideInExplanations",
        ] as const;
        only(b, [...switches, "disabledProfiles", ...Object.keys(listKeys), "crisisResources"]);
        const { outsideKnowledge, outsideInArguments, outsideInExplanations, ...living } = flags(b, switches);
        const patch: Partial<LibraryPolicy> = {
          ...living,
          ...lists(b, { ...listKeys, disabledProfiles: listProfiles().map((p) => p.id) }),
        };
        const crisis = b["crisisResources"];
        if (crisis !== undefined && (typeof crisis !== "string" || crisis.length > maxCrisisChars))
          throw problems.validation([{ path: "crisisResources", code: "invalid" }]);
        const by = me(ctx).userId;
        const { options: _o, ...before } = libraryView();
        void _o;
        transaction(d.db, () => {
          if (Object.keys(patch).length) policy.setLibrary(patch, by);
          if (outsideKnowledge !== undefined) settings.set("conversation.outsideKnowledge", outsideKnowledge, by);
          if (outsideInArguments !== undefined) settings.set("conversation.outsideInArguments", outsideInArguments, by);
          if (outsideInExplanations !== undefined)
            settings.set("conversation.outsideInExplanations", outsideInExplanations, by);
          if (typeof crisis === "string") settings.set("safety.crisisResources", crisis.trim(), by);
          const { options: _a, ...after } = libraryView();
          void _a;
          d.accounts.audit(by, "settings.policy", [], before, after);
        });
        return { status: 200, json: libraryView() };
      },
    },
    {
      method: "GET",
      path: "/api/v1/admin/books/{policyBookId}/policy",
      access: "admin",
      operationId: "getBookPolicy",
      handler: (ctx) => ({ status: 200, json: bookView(book(ctx)) }),
    },
    {
      method: "PUT",
      path: "/api/v1/admin/books/{policyBookId}/policy",
      access: "admin",
      operationId: "updateBookPolicy",
      handler: async (ctx) => {
        const bookId = book(ctx);
        const b = await object(ctx);
        const switches = ["profileDisabled", "livingFirstPersonOff", "accusedEnabled", "perpetratorEnabled"] as const;
        only(b, [...switches, ...Object.keys(listKeys)]);
        const patch: Partial<BookPolicy> = { ...flags(b, switches), ...lists(b, listKeys) };
        const by = me(ctx).userId;
        transaction(d.db, () => {
          const before = policy.book(bookId);
          d.accounts.audit(by, "book.policy", [bookId], before, policy.setBook(bookId, patch, by));
        });
        return { status: 200, json: bookView(bookId) };
      },
    },
    {
      method: "GET",
      path: "/api/v1/admin/books/{policyBookId}/people",
      access: "admin",
      operationId: "listBookPeople",
      handler: (ctx) => {
        const bookId = book(ctx);
        spoilersRevealed(ctx);
        return { status: 200, json: { contributors: policy.contributors(bookId), people: d.people(bookId) } };
      },
    },
    {
      method: "PUT",
      path: "/api/v1/admin/books/{policyBookId}/people/{entityId}",
      access: "admin",
      operationId: "classifyBookPerson",
      handler: async (ctx) => {
        const bookId = book(ctx);
        const entityId = ctx.params["entityId"]!;
        const next = classification(await object(ctx));
        const before = d.people(bookId).find((x) => x.id === entityId);
        if (!before) throw problems.notFound();
        const by = me(ctx).userId;
        transaction(d.db, () => {
          policy.setEntity(bookId, entityId, next, by);
          const was = { realPerson: before.realPerson, policyRole: before.policyRole };
          d.accounts.audit(by, "book.classify-person", [bookId, entityId], was, next);
        });
        d.onPeopleChanged(bookId);
        const { also: _also, ...person } = before;
        void _also;
        return { status: 200, json: { ...person, ...next, source: "admin" } };
      },
    },
    {
      method: "PUT",
      path: "/api/v1/admin/contributors/{contributorId}/classification",
      access: "admin",
      operationId: "classifyContributor",
      handler: async (ctx) => {
        const id = ctx.params["contributorId"]!;
        const next = classification(await object(ctx));
        const by = me(ctx).userId;
        const { source: _s, ...before } = policy.contributor(id);
        void _s;
        transaction(d.db, () => {
          if (!policy.setContributor(id, next, by)) throw problems.notFound();
          d.accounts.audit(by, "contributor.classify", [id], before, next);
        });
        return { status: 200, json: { contributorId: id, ...policy.contributor(id) } };
      },
    },
  ];
}
