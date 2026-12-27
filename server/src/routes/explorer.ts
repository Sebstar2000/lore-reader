// SPDX-License-Identifier: AGPL-3.0-only
// Views of what the book has said so far (explorer-views, web-app WEB-58): "who is this?" and "where was
// I?". Both read through the bounded data layer under a boundary from server-held reading state, and call
// no model.
import type { Boundary, BoundaryMode, BoundaryService, PositionHint } from "../boundary/service.ts";
import { boundaryProblem, boundaryProblems } from "../boundary/service.ts";
import type { WhoAnswer } from "../explorer/who.ts";
import { problems } from "../http/problem.ts";
import type { RouteDef } from "../http/router.ts";
import type { Recap } from "../recaps/recap.ts";
import { me } from "./accounts.ts";
import { positionOf, visible } from "./conversations.ts";

const maxText = 2000;

export function explorerRoutes(d: {
  boundary: BoundaryService;
  who(b: Boundary, text: string): WhoAnswer;
  recap(b: Boundary): Recap;
  /** The page on screen as points in the current text, or null when it cannot be found there. */
  page(hint: PositionHint): unknown;
}): RouteDef[] {
  /**
   * Where the answer stops. A page the client names decides it with the stored state (BND-1); one that is not
   * in this book's text is refused, never answered from the stored place instead (B12, BND-34).
   */
  const upTo = (userId: string, bookId: string, mode: BoundaryMode, hint: PositionHint | undefined): Boundary => {
    // Resolved first: whether a page is in a book is not told to someone who cannot open it (BND-7).
    const b = d.boundary.resolve(userId, { bookIds: [bookId] }, mode, {}, hint);
    if (hint && (hint.bookId !== bookId || !d.page(hint))) throw boundaryProblems.unavailable("unresolvable-locator");
    return b;
  };
  const refused = (e: unknown): never => {
    throw boundaryProblem(e) ?? e;
  };
  return [
    {
      // A POST that changes nothing: the selected words stay out of URLs and request logs.
      method: "POST",
      path: "/api/v1/books/{bookId}/who-is",
      access: "user",
      operationId: "whoIs",
      handler: async (ctx) => {
        const body = ((await ctx.body()) ?? {}) as Record<string, unknown>;
        const text = body["text"];
        if (typeof text !== "string" || !text.trim() || text.length > maxText)
          throw problems.validation([{ path: "text", code: "invalid" }]);
        const hint = positionOf(body["position"]);
        try {
          const b = upTo(me(ctx).userId, ctx.params["bookId"]!, "follow", hint);
          return { status: 200, json: d.who(b, text) };
        } catch (e) {
          return refused(e);
        }
      },
    },
    {
      method: "GET",
      path: "/api/v1/books/{bookId}/recap",
      access: "user",
      operationId: "getRecap",
      handler: (ctx) => {
        const hint = visible(ctx);
        try {
          // Up to here for every policy: a recap of an open book also ends where the reader is.
          const b = upTo(me(ctx).userId, ctx.params["bookId"]!, "up-to-here", hint);
          return { status: 200, json: d.recap(b) };
        } catch (e) {
          return refused(e);
        }
      },
    },
  ];
}
