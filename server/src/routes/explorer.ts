// SPDX-License-Identifier: AGPL-3.0-only
// Views of what the book has said so far (explorer-views, web-app WEB-58): "who is this?" and "where was
// I?". Both read through the bounded data layer under a boundary from server-held reading state, and call
// no model.
import type { Boundary, BoundaryService } from "../boundary/service.ts";
import { boundaryProblem } from "../boundary/service.ts";
import type { WhoAnswer } from "../explorer/who.ts";
import { problems } from "../http/problem.ts";
import type { RouteDef } from "../http/router.ts";
import type { Recap } from "../recaps/recap.ts";
import { me } from "./accounts.ts";
import { positionOf } from "./conversations.ts";

const maxText = 2000;

export function explorerRoutes(d: {
  boundary: BoundaryService;
  who(b: Boundary, text: string): WhoAnswer;
  recap(b: Boundary): Recap;
}): RouteDef[] {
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
          const b = d.boundary.resolve(me(ctx).userId, { bookIds: [ctx.params["bookId"]!] }, "follow", {}, hint);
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
        try {
          // Up to here for every policy: a recap of an open book also ends where the reader is.
          const b = d.boundary.resolve(me(ctx).userId, { bookIds: [ctx.params["bookId"]!] }, "up-to-here");
          return { status: 200, json: d.recap(b) };
        } catch (e) {
          return refused(e);
        }
      },
    },
  ];
}
