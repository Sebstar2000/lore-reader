// SPDX-License-Identifier: AGPL-3.0-only
// Boundary routes (boundary-and-context §4.1, BND-9, BND-26): the caller's boundary for a book, for the
// conversation header and boundary marker (B8), and the per-book admin exemption list for the term
// index. Neither returns book knowledge: the boundary route carries labels and kinds, never terms or
// text, and the exemption list holds only what admins typed.
import type { BoundaryMode, BoundaryService } from "../boundary/service.ts";
import { boundaryModes, boundaryProblem } from "../boundary/service.ts";
import { bookNotFound } from "../access/books.ts";
import { problems } from "../http/problem.ts";
import type { RouteDef } from "../http/router.ts";
import { me } from "./accounts.ts";

const maxExemptions = 500;

/** The admin exemption list (BND-26): only what admins typed, never the term index itself. */
export interface ExemptionList {
  /** Every book with exemptions that the user can open. */
  allExemptions(userId: string): { bookId: string; terms: string[] }[];
  setExemptions(bookId: string, terms: readonly string[], by: string | null): string[];
}

export function boundaryRoutes(d: {
  boundary: BoundaryService;
  terms: ExemptionList;
  canAccess: (userId: string, bookId: string) => boolean;
}): RouteDef[] {
  return [
    {
      method: "GET",
      path: "/api/v1/books/{bookId}/boundary",
      access: "user",
      operationId: "getBoundary",
      handler: (ctx) => {
        const mode = (ctx.url.searchParams.get("mode") ?? "follow") as BoundaryMode;
        if (!boundaryModes.includes(mode)) throw problems.validation([{ path: "mode", code: "invalid" }]);
        try {
          const b = d.boundary.resolve(me(ctx).userId, { bookIds: [ctx.params["bookId"]!] }, mode);
          return {
            status: 200,
            json: {
              key: b.key,
              mode: b.mode,
              books: b.books.map((x) => ({
                bookId: x.bookId,
                contentVersion: x.contentVersion,
                policy: x.policyApplied,
                kind: x.kind,
                label: x.label,
                signpostForward: x.signpostForward,
              })),
            },
          };
        } catch (e) {
          throw boundaryProblem(e) ?? e;
        }
      },
    },
    {
      method: "GET",
      path: "/api/v1/admin/term-exemptions",
      access: "admin",
      operationId: "listTermExemptions",
      handler: (ctx) => ({ status: 200, json: { books: d.terms.allExemptions(me(ctx).userId) } }),
    },
    {
      method: "PUT",
      path: "/api/v1/admin/term-exemptions/{exemptBookId}",
      access: "admin",
      operationId: "setTermExemptions",
      handler: async (ctx) => {
        const bookId = ctx.params["exemptBookId"]!;
        // Only books the admin can open: a private book is not theirs to tune (P2).
        if (!d.canAccess(me(ctx).userId, bookId)) throw bookNotFound();
        const body = (await ctx.body()) as { terms?: unknown } | null;
        const terms = body?.terms;
        if (
          !Array.isArray(terms) ||
          terms.length > maxExemptions ||
          terms.some((t) => typeof t !== "string" || t.trim().length === 0 || t.length > 120)
        )
          throw problems.validation([{ path: "terms", code: "invalid" }]);
        return {
          status: 200,
          json: { bookId, terms: d.terms.setExemptions(bookId, terms as string[], me(ctx).userId) },
        };
      },
    },
  ];
}
