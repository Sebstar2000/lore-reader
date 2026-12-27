// SPDX-License-Identifier: AGPL-3.0-only
// Context routes (boundary-and-context §4.7, BND-43, BND-44): a kept trace, as its viewer may see it, and
// the admin dry run, which runs the real assembly engine offline for a book, place, mode, voice and
// question without calling the chat model, and returns the per-layer breakdown, the full input and the
// trace. The dry run reads the book only through the engine and the bounded data layer.
import type { Point } from "@lore/api";
import { bookNotFound } from "../access/books.ts";
import type { Boundary, BoundaryMode, BoundaryService } from "../boundary/service.ts";
import { boundaryModes, boundaryProblem } from "../boundary/service.ts";
import { ContextError, type Assembler, type Rules, type VoiceInput } from "../context/assemble.ts";
import { breakdown, dumpInput, traceSnapshot } from "../context/dryrun.ts";
import { recipes, type RecipeId } from "../context/recipes.ts";
import type { TraceStore } from "../context/traces.ts";
import { ProblemError, problems } from "../http/problem.ts";
import type { RouteDef } from "../http/router.ts";
import { me } from "./accounts.ts";

export const contextProblems: Record<ContextError["code"], () => ProblemError> = {
  "selection-outside-boundary": () =>
    new ProblemError(
      409,
      "context.selection-outside-boundary",
      "That passage is past where you've read",
      "The selection ends past how far you have read. Mark the book as read up to there first, or choose an earlier passage.",
    ),
  "selection-outside-horizon": () =>
    new ProblemError(
      409,
      "context.selection-outside-horizon",
      "They weren't there for that passage",
      "This voice doesn't know that part of the book. Choose the book as the voice to ask about it.",
    ),
  "selection-outside-scope": () =>
    new ProblemError(
      409,
      "context.selection-outside-scope",
      "That passage is from another part",
      "You asked for an answer from one part of the book only, and the passage is not in it. Remove the passage or the limit.",
    ),
  "voice-unavailable": () =>
    new ProblemError(409, "context.voice-unavailable", "That voice isn't available here", "Choose another voice."),
  "capability-missing": () =>
    new ProblemError(
      409,
      "context.capability-missing",
      "Not ready yet",
      "This voice needs book data that has not been prepared yet.",
    ),
  "budget-refused": () =>
    new ProblemError(
      409,
      "context.budget-refused",
      "Too long to answer",
      "The question and selection are too long for this answer's budget. Shorten them and try again.",
    ),
  "draft-outdated": () =>
    new ProblemError(
      409,
      "context.draft-outdated",
      "This answer can't be continued",
      "What this voice can speak of has changed since it began. Ask for the answer again instead.",
    ),
};

/** Maps a context error to its problem (one spelling per code, D25). */
export function contextProblem(e: unknown): ProblemError | null {
  return e instanceof ContextError ? contextProblems[e.code]() : null;
}

/** Until conversation composes persona instructions (M14), a dry run may pass its own rules text. */
const placeholderRules: Rules = {
  text: "Persona instructions are composed by the conversation area. Answer from the numbered passages and cite them.",
  templates: [{ name: "dry-run-placeholder", sha: "none" }],
};

function point(v: unknown): Point | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (
    typeof v === "object" &&
    Number.isInteger((v as Point).seq) &&
    Number.isInteger((v as Point).offset) &&
    (v as Point).seq >= -1 &&
    (v as Point).offset >= 0
  )
    return { seq: (v as Point).seq, offset: (v as Point).offset };
  throw problems.validation([{ path: "point", code: "invalid" }]);
}

export function contextRoutes(d: {
  traces: TraceStore;
  engine: Assembler;
  boundary: BoundaryService;
  canAccess: (userId: string, bookId: string) => boolean;
  composeRules?: (bookId: string, voiceId: string, stance: string) => Rules;
  /** The voice as conversation hands it to assembly (persona plan, horizon); null when it may not speak. */
  voice: (b: Boundary, voiceId: string, stance: string) => VoiceInput | null;
}): RouteDef[] {
  return [
    {
      method: "GET",
      path: "/api/v1/context-traces/{traceId}",
      access: "user",
      operationId: "getContextTrace",
      handler: (ctx) => {
        const u = me(ctx);
        const t = d.traces.get(ctx.params["traceId"]!, { userId: u.userId, admin: u.role === "admin" });
        if (!t) throw problems.notFound();
        return { status: 200, json: t };
      },
    },
    {
      method: "POST",
      path: "/api/v1/admin/context/dry-run",
      access: "admin",
      operationId: "dryRunContext",
      handler: async (ctx) => {
        const u = me(ctx);
        const body = ((await ctx.body()) ?? {}) as Record<string, unknown>;
        const bookId = body["bookId"];
        const question = body["question"];
        const mode = (body["mode"] ?? "follow") as BoundaryMode;
        const recipeId = (body["recipe"] ?? "chat") as RecipeId;
        const fields: { path: string; code: string }[] = [];
        if (typeof bookId !== "string" || !bookId) fields.push({ path: "bookId", code: "required" });
        if (typeof question !== "string" || !question.trim() || question.length > 4000)
          fields.push({ path: "question", code: "invalid" });
        if (!boundaryModes.includes(mode)) fields.push({ path: "mode", code: "invalid" });
        if (!(recipeId in recipes)) fields.push({ path: "recipe", code: "invalid" });
        if (body["rules"] !== undefined && (typeof body["rules"] !== "string" || body["rules"].length > 20_000))
          fields.push({ path: "rules", code: "invalid" });
        if (fields.length) throw problems.validation(fields);
        if (!d.canAccess(u.userId, bookId as string)) throw bookNotFound();
        const position = point(body["position"]);
        const frontier = point(body["frontier"]);
        const sel = body["selection"] as { start?: unknown; end?: unknown } | undefined;
        try {
          const b =
            position === undefined || position === null
              ? d.boundary.resolve(u.userId, { bookIds: [bookId as string] }, mode)
              : d.boundary.resolveAt(u.userId, bookId as string, mode, {
                  position,
                  ...(frontier !== undefined ? { frontier } : {}),
                });
          const voiceId = typeof body["voice"] === "string" ? body["voice"] : `book:${bookId as string}`;
          const stance = typeof body["stance"] === "string" ? body["stance"] : "default";
          const rules =
            typeof body["rules"] === "string"
              ? { text: body["rules"], templates: [{ name: "dry-run-supplied", sha: "none" }] }
              : (d.composeRules?.(bookId as string, voiceId, stance) ?? placeholderRules);
          const voice = d.voice(b, voiceId, stance);
          if (!voice) throw new ContextError("voice-unavailable", "the voice is not available at this boundary");
          const a = await d.engine.assemble({
            voice,
            rules,
            boundary: b,
            question: question as string,
            ...(sel ? { selection: { bookId: bookId as string, start: point(sel.start)!, end: point(sel.end)! } } : {}),
            recipe: recipes[recipeId],
          });
          return {
            status: 200,
            json: {
              breakdown: breakdown(a),
              input: dumpInput(a),
              parts: a.parts,
              citationMap: a.citationMap,
              trace: a.trace,
              snapshot: traceSnapshot(a.trace),
            },
          };
        } catch (e) {
          throw boundaryProblem(e) ?? contextProblem(e) ?? e;
        }
      },
    },
  ];
}
