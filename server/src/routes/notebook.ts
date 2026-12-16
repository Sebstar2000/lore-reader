// SPDX-License-Identifier: AGPL-3.0-only
// Notebook routes (annotations-and-notebook §6): the per-book annotation list and export. Creating,
// editing and deleting go through the sync protocol (NOTE-42); these only read the session user's own
// records (P1). They take the book as a query parameter rather than a `{bookId}` path, because a reader
// keeps their notes on a book they can no longer open (NOTE-40); nothing here reads book text beyond
// location labels, and those only for a book the reader can open.
import type { Clock } from "../determinism.ts";
import { problems } from "../http/problem.ts";
import type { RequestContext, RouteDef } from "../http/router.ts";
import type { Annotations, ListFilters } from "../notebook/annotations.ts";
import { type ExportFormat, toJson, toMarkdown, toWebAnnotation } from "../notebook/export.ts";
import { me } from "./accounts.ts";

const ID = /^[A-Za-z0-9_-]{1,64}$/;

function filters(ctx: RequestContext): ListFilters {
  const q = ctx.url.searchParams;
  const f: ListFilters = {};
  const pick = (name: keyof ListFilters, allowed: readonly string[] | RegExp): void => {
    const v = q.get(name);
    if (v === null || v === "") return;
    const ok = Array.isArray(allowed) ? allowed.includes(v) : (allowed as RegExp).test(v);
    if (!ok) throw problems.validation([{ path: name, code: "invalid" }]);
    (f as Record<string, string>)[name] = v;
  };
  pick("kind", ["highlight", "note", "bookmark"]);
  pick("colour", ["yellow", "green", "blue", "pink", "purple"]);
  pick("status", ["exact", "moved", "fuzzy", "orphaned", "needs-repair"]);
  pick("tag", ID);
  pick("sort", ["book", "date"]);
  return f;
}

export function notebookRoutes(d: { annotations: Annotations; clock: Clock }): RouteDef[] {
  const { annotations } = d;
  return [
    {
      method: "GET",
      path: "/api/v1/annotations",
      access: "user",
      operationId: "listAnnotations",
      handler: (ctx) => {
        const bookId = ctx.url.searchParams.get("bookId");
        if (!bookId || !ID.test(bookId)) throw problems.validation([{ path: "bookId", code: "required" }]);
        return { status: 200, json: annotations.list(me(ctx).userId, bookId, filters(ctx)) };
      },
    },
    {
      method: "GET",
      path: "/api/v1/annotations/export",
      access: "user",
      operationId: "exportAnnotations",
      handler: (ctx) => {
        const q = ctx.url.searchParams;
        const format = (q.get("format") ?? "json") as ExportFormat;
        if (!["json", "markdown", "web-annotation"].includes(format))
          throw problems.validation([{ path: "format", code: "invalid" }]);
        const bookId = q.get("bookId");
        if (bookId !== null && !ID.test(bookId)) throw problems.validation([{ path: "bookId", code: "invalid" }]);
        const userId = me(ctx).userId;
        const f = filters(ctx);
        // A book's notebook, a filtered result, or everything (NOTE-30).
        const books = (bookId ? [bookId] : annotations.bookIds(userId)).map((b) =>
          annotations.list(userId, b, { ...f, sort: f.sort ?? "book" }),
        );
        const tags = annotations.tags(userId);
        const at = d.clock.now().toISOString();
        const stamp = at.slice(0, 10);
        const file = (ext: string): string => `attachment; filename="lore-notebook-${stamp}.${ext}"`;
        if (format === "markdown") {
          return {
            status: 200,
            text: toMarkdown(books, tags, at),
            headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": file("md") },
          };
        }
        if (format === "web-annotation") {
          return {
            status: 200,
            text: JSON.stringify(toWebAnnotation(books, tags, at), null, 2),
            headers: {
              "content-type": 'application/ld+json; profile="http://www.w3.org/ns/anno.jsonld"',
              "content-disposition": file("jsonld"),
            },
          };
        }
        return {
          status: 200,
          text: JSON.stringify(toJson(books, tags, at), null, 2),
          headers: { "content-type": "application/json; charset=utf-8", "content-disposition": file("json") },
        };
      },
    },
  ];
}
