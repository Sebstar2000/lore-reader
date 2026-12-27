// SPDX-License-Identifier: AGPL-3.0-only
// A real instance for tests of what a story's knowledge serves: the built-in facets, the synthetic story
// extracted by the scripted model (narrative.ts), and a reader who can be moved. No live calls.
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Point } from "@lore/api";
import type { App } from "../app.ts";
import { computeBoundary, type Boundary } from "../boundary/core.ts";
import type { TextView } from "../boundary/view.ts";
import { chatModel, FakeAdapter } from "./ai.ts";
import { cookieFor, startTestApp, testEnv, type TestEnv } from "./harness.ts";
import { api, fixturesDir, importBook, readingBasis, type Client } from "./library.ts";
import { narrativeResponder, type CastMember, type ResponderOptions } from "./narrative.ts";

const env = {
  LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "1000000",
  LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "1000000",
  LORE_INGESTION__AUTO_TIER: "readable",
};

/** A real instance with the built-in facets and a scripted model. */
export interface World {
  t: TestEnv;
  app: App;
  calls: string[];
  options: ResponderOptions;
  providerId: string;
  adminId: string;
  admin: Client;
  fake: FakeAdapter;
}

let worlds: World[] = [];
/** Stop every instance made since the last call: a test file passes this to `afterEach`. */
export async function stopWorlds(): Promise<void> {
  for (const w of worlds) {
    await w.app.stop("test");
    w.t.cleanup();
  }
  worlds = [];
}

export async function world(cast: readonly CastMember[]): Promise<World> {
  const t = testEnv(env);
  const fake = new FakeAdapter();
  const r = narrativeResponder(cast);
  fake.respond = r.respond;
  // No facets option: the built-in modules register, as on a serving instance.
  const app = await startTestApp(t, { ai: { adapters: { "openai-compatible": fake }, sleep: async () => {} } });
  const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  const p = app.ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
  app.ai.providers.setSecret(p.id, "test-key");
  app.ai.catalogue.put(chatModel("fake:chat-a", { contextWindow: 200_000 }));
  for (const role of ["extract", "judge"] as const)
    app.ai.providers.bind({ role, providerId: p.id, modelId: "fake:chat-a" }, null);
  const w = {
    t,
    app,
    calls: r.calls,
    options: r.options,
    providerId: p.id,
    adminId,
    admin: { app, headers: cookieFor(app, adminId) },
    fake,
  };
  worlds.push(w);
  return w;
}

export async function extracted(w: World, bytes: Buffer, name: string): Promise<{ bookId: string; version: string }> {
  const rec = await importBook(w.admin, bytes, name);
  await w.app.ingestion.runner.idle();
  const bookId = rec.result!.bookId;
  const job = w.app.ingestion.schedule(bookId, "narrative", { by: w.adminId, approve: true });
  if (!job) throw new Error("no extraction was scheduled");
  await w.app.ingestion.runner.idle();
  const done = w.app.ingestion.jobs.latest(bookId, "extract", "narrative")!;
  if (done.state !== "succeeded") throw new Error(`extraction ${done.state}: ${JSON.stringify(done.error)}`);
  return { bookId, version: rec.result!.contentVersion };
}

/** The synthetic story's text file. */
export const synthetic = (): Buffer =>
  readFileSync(path.join(fixturesDir, "synthetic", "synthetic-story", "the-lamplighter-of-vessmoor.txt"));

/** The progressive boundary of a reader exactly at `p`. */
export function at(view: TextView, p: Point): Boundary {
  return computeBoundary({
    userId: "test",
    mode: "follow",
    now: new Date(0),
    scope: "book",
    members: [
      {
        view,
        policy: "progressive",
        frontier: p,
        position: p,
        storedRange: null,
        hint: null,
        reachedUnits: [],
        toleranceChars: 0,
      },
    ],
  });
}

/** Move the reader to the end of block `seq`: forward by marking read, or back. */
export async function readTo(w: World, bookId: string, version: string, seq: number, back = false): Promise<void> {
  const blocks = w.app.text.view(bookId).blocks;
  const state = await api(w.admin, "GET", `/api/v1/books/${bookId}/reading?expectedOwner=${w.adminId}`);
  const r = await api(w.admin, "POST", `/api/v1/books/${bookId}/reading/${back ? "move-back" : "mark-read"}`, {
    expectedOwner: w.adminId,
    ...(back
      ? { baseRevision: state.json.revision, confirmed: true }
      : { basis: await readingBasis(w.admin, w.adminId, bookId) }),
    contentVersion: version,
    locator: { blockId: blocks[seq]!.id, offset: blocks[seq]!.text.length },
  });
  if (r.status !== 200) throw new Error(`move to ${seq}: ${r.status} ${JSON.stringify(r.json)}`);
}

/** The end of the first counting occurrence of `quote`. */
export function endOf(view: TextView, quote: string): Point {
  for (const b of view.blocks) {
    if (!view.counts(b.seq)) continue;
    const i = b.text.indexOf(quote);
    if (i >= 0) return { seq: b.seq, offset: i + quote.length };
  }
  throw new Error(`no ${quote}`);
}

/**
 * Give the instance a chat model that answers `answer` and records the book context it was given; returns
 * a function that asks one question in a new conversation with a voice and resolves to that context.
 */
export function asker(w: World, answer = "I would rather not say."): (voiceId: string, text: string) => Promise<Asked> {
  w.app.ai.providers.bind({ role: "chat", providerId: w.providerId, modelId: "fake:chat-a" }, null);
  const prev = w.fake.respond!;
  const last: { system: string; context: string } = { system: "", context: "" };
  w.fake.respond = (req) => {
    const of = (kind: string): string =>
      req.parts
        .filter((x) => x.kind === kind)
        .map((x) => x.text)
        .join("\n");
    if (!of("system").includes("AI simulation")) return prev(req);
    last.system = of("system");
    last.context = of("context");
    return { text: answer };
  };
  let n = 0;
  return async (voiceId, text) => {
    const id = `conv_asked_${String(++n).padStart(4, "0")}`;
    last.system = last.context = "";
    const c = await api(w.admin, "POST", "/api/v1/conversations", {
      id,
      bookIds: [voiceId.split(":")[1]!],
      participants: [{ voiceId }],
      boundaryMode: "follow",
    });
    if (c.status !== 201) return { status: c.status, code: c.json.code, conversationId: id, ...last };
    const t = await turn(w, id, text);
    return { ...t, conversationId: id, ...last };
  };
}

export interface Asked {
  status: number;
  code?: string;
  conversationId: string;
  /** What the model was told about its part, and the book context it was given. */
  system: string;
  context: string;
}

let turns = 0;
/** Post one turn to a conversation and wait for the reply to finish. */
export async function turn(w: World, id: string, text: string): Promise<{ status: number; code?: string }> {
  const res = await fetch(`http://127.0.0.1:${w.app.port()}/api/v1/conversations/${id}/turns`, {
    method: "POST",
    headers: { ...w.admin.headers, "content-type": "application/json" },
    body: JSON.stringify({ clientTurnId: `turn_asked_${String(++turns).padStart(4, "0")}`, text }),
  });
  const out = await res.text();
  return res.status === 200
    ? { status: 200 }
    : { status: res.status, code: (JSON.parse(out) as { code: string }).code };
}
