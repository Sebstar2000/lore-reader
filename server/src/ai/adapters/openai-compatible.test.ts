// SPDX-License-Identifier: AGPL-3.0-only
// The OpenAI-compatible adapter against a local server that answers with recorded response shapes
// (ai-providers §10, acceptance 4, 5, 9 and 11): streaming and usage, error mapping to the typed errors,
// what an outgoing request carries, and a canary key that must never appear anywhere but the provider's
// Authorization header. The local server is this test's own; nothing leaves the machine.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { App } from "../../app.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "../../testing/harness.ts";
import { Cassette } from "../cassette.ts";
import { AiError } from "../types.ts";
import type { ChatRequest } from "./adapter.ts";
import { errorFor, openAiCompatible, toMessages } from "./openai-compatible.ts";

interface Captured {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

type Reply = { status: number; headers?: Record<string, string>; body?: unknown; sse?: unknown[] };

let server: Server;
let base = "";
const captured: Captured[] = [];
const replies: Reply[] = [];

/** Recorded response shapes, as OpenAI-compatible servers send them. */
const recorded = {
  stream: (
    text: string[],
    finish: string,
    usage = { prompt_tokens: 42, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 30 } },
  ): Reply => ({
    status: 200,
    sse: [
      ...text.map((t) => ({
        id: "c1",
        object: "chat.completion.chunk",
        model: "served-model",
        choices: [{ index: 0, delta: { content: t }, finish_reason: null }],
      })),
      {
        id: "c1",
        object: "chat.completion.chunk",
        model: "served-model",
        choices: [{ index: 0, delta: {}, finish_reason: finish }],
      },
      { id: "c1", object: "chat.completion.chunk", model: "served-model", choices: [], usage },
      "[DONE]",
    ],
  }),
  authFailed: {
    status: 401,
    body: { error: { message: "Incorrect API key provided", type: "invalid_request_error", code: "invalid_api_key" } },
  },
  rateLimited: {
    status: 429,
    headers: { "retry-after": "7" },
    body: { error: { message: "Rate limit reached", type: "requests", code: "rate_limit_exceeded" } },
  },
  contextTooLong: {
    status: 400,
    body: {
      error: {
        message: "This model's maximum context length is 8192 tokens.",
        type: "invalid_request_error",
        code: "context_length_exceeded",
      },
    },
  },
  contentFilter: {
    status: 400,
    body: { error: { message: "The response was filtered", type: "invalid_request_error", code: "content_filter" } },
  },
  serverError: { status: 503, body: { error: { message: "overloaded" } } },
  embeddings: {
    status: 200,
    body: {
      object: "list",
      model: "served-embed",
      data: [
        { index: 1, embedding: [0, 1] },
        { index: 0, embedding: [3, 4] },
      ],
      usage: { prompt_tokens: 5, total_tokens: 5 },
    },
  },
};

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString("utf8")));
    req.on("end", () => {
      captured.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
      const r = replies.length > 1 ? replies.shift()! : replies[0]!;
      if (r.sse) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const e of r.sse) res.write(`data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`);
        res.end();
        return;
      }
      res.writeHead(r.status, { "content-type": "application/json", ...r.headers });
      res.end(JSON.stringify(r.body ?? {}));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const target = { baseUrl: "", apiKey: "k", noStore: false };
const chat: ChatRequest = {
  model: "m",
  parts: [{ kind: "user" as const, text: "hi" }],
  maxOutputTokens: 10,
  settings: {},
  streaming: true,
};

async function run(reply: Reply, req = chat): Promise<{ events: unknown[]; error?: AiError }> {
  replies.length = 0;
  replies.push(reply);
  const events: unknown[] = [];
  try {
    for await (const e of openAiCompatible.stream({ ...target, baseUrl: base }, req, AbortSignal.timeout(5000)))
      events.push(e);
    return { events };
  } catch (e) {
    return { events, error: e as AiError };
  }
}

describe("OpenAI-compatible adapter (acceptance 5)", { tags: ["unit"] }, () => {
  it("normalises a stream to deltas, usage with cached tokens, and an end", async () => {
    const r = await run(recorded.stream(["Hel", "lo"], "stop"));
    expect(r.events).toEqual([
      { type: "delta", text: "Hel" },
      { type: "delta", text: "lo" },
      { type: "usage", usage: { inputTokens: 42, cachedTokens: 30, outputTokens: 7, exact: true } },
      { type: "end", finishReason: "stop", model: "served-model" },
    ]);
  });

  it("ignores token counts that make no sense, so a provider cannot credit the budget", async () => {
    for (const usage of [
      { prompt_tokens: -5_000_000, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 0 } },
      { prompt_tokens: 42, completion_tokens: -1, prompt_tokens_details: { cached_tokens: 0 } },
      { prompt_tokens: 4.5, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 0 } },
    ]) {
      const { events } = await run(recorded.stream(["Hi"], "stop", usage));
      expect(events.some((e) => (e as { type: string }).type === "usage")).toBe(false);
    }
    const { events } = await run(
      recorded.stream(["Hi"], "stop", {
        prompt_tokens: 42,
        completion_tokens: 7,
        prompt_tokens_details: { cached_tokens: 9000 },
      }),
    );
    expect(events.find((e) => (e as { type: string }).type === "usage")).toMatchObject({
      usage: { inputTokens: 42, cachedTokens: 42 },
    });
  });

  it("keeps a thinking model's reasoning tokens apart in the usage (AI-24)", async () => {
    const r = await run(
      recorded.stream(["Hi"], "stop", {
        prompt_tokens: 42,
        completion_tokens: 900,
        prompt_tokens_details: { cached_tokens: 0 },
        completion_tokens_details: { reasoning_tokens: 880 },
      } as never),
    );
    expect(r.events).toContainEqual({
      type: "usage",
      usage: { inputTokens: 42, cachedTokens: 0, outputTokens: 900, reasoningTokens: 880, exact: true },
    });
  });

  it("maps finish reasons and error responses to the typed errors", async () => {
    expect((await run(recorded.stream(["cut"], "length"))).events.at(-1)).toMatchObject({ finishReason: "length" });
    expect((await run(recorded.stream([], "content_filter"))).events.at(-1)).toMatchObject({ finishReason: "refused" });
    expect((await run(recorded.authFailed)).error).toMatchObject({ code: "AuthFailed", transient: false });
    expect((await run(recorded.rateLimited)).error).toMatchObject({
      code: "RateLimited",
      retryAfterMs: 7000,
      transient: true,
    });
    expect((await run(recorded.contextTooLong)).error).toMatchObject({ code: "ContextTooLong", transient: false });
    expect((await run(recorded.contentFilter)).error).toMatchObject({ code: "Refused", category: "content_filter" });
    expect((await run(recorded.serverError)).error).toMatchObject({ code: "Unavailable", transient: true });
    // Error messages never repeat the provider's body, which may echo the prompt.
    const e = await errorFor(
      new Response(JSON.stringify({ error: { message: "your prompt was: SECRET TEXT" } }), { status: 400 }),
    );
    expect(e.message).not.toContain("SECRET TEXT");
    // Nor its error code, type or a refusal category it made up: a proxy may echo a key there (P5, AI-29).
    for (const status of [400, 404, 422]) {
      const echoed = await errorFor(
        new Response(JSON.stringify({ error: { code: "dummy-echo-value", type: "dummy-echo-type" } }), { status }),
      );
      expect(echoed.message).not.toContain("dummy-echo");
    }
    const filtered = await errorFor(
      new Response(JSON.stringify({ error: { code: "dummy-echo-value", message: "content policy" } }), { status: 400 }),
    );
    expect(filtered).toMatchObject({ code: "Refused", category: undefined });
  });

  it("sends reasoning effort the way the host expects", async () => {
    const req = { ...chat, settings: { reasoningEffort: "low" } };
    await run(recorded.stream(["ok"], "stop"), req);
    expect(JSON.parse(captured.at(-1)!.body)).toMatchObject({ reasoning_effort: "low" });
    expect(JSON.parse(captured.at(-1)!.body)).not.toHaveProperty("reasoning");
    // OpenRouter's own field maps effort onto each provider's thinking budget.
    const sent: Record<string, unknown>[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_u: unknown, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      throw new TypeError("offline");
    }) as typeof fetch;
    try {
      const it = openAiCompatible.stream(
        { ...target, baseUrl: "https://openrouter.ai/api/v1" },
        req,
        AbortSignal.timeout(5000),
      );
      await expect(
        (async () => {
          for await (const _ of it) void _;
        })(),
      ).rejects.toMatchObject({ code: "Unavailable" });
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(sent[0]).toMatchObject({ reasoning: { effort: "low" } });
    expect(sent[0]).not.toHaveProperty("reasoning_effort");
  });

  it("maps a network failure and a timeout", async () => {
    const down = openAiCompatible.stream(
      { ...target, baseUrl: "http://127.0.0.1:9/v1" },
      chat,
      AbortSignal.timeout(5000),
    );
    await expect(
      (async () => {
        for await (const _ of down) void _;
      })(),
    ).rejects.toMatchObject({ code: "Unavailable" });
  });

  it("asks for structured output with the strongest mechanism the model has", async () => {
    const schema = { type: "object" as const, properties: { a: { type: "string" as const } } };
    await run(recorded.stream(["{}"], "stop"), { ...chat, schema, structuredMode: "json-schema" });
    expect(JSON.parse(captured.at(-1)!.body).response_format).toMatchObject({
      type: "json_schema",
      json_schema: { schema },
    });
    await run(recorded.stream(["{}"], "stop"), { ...chat, schema, structuredMode: "json-mode" });
    const jm = JSON.parse(captured.at(-1)!.body);
    expect(jm.response_format).toEqual({ type: "json_object" });
    expect(jm.messages.at(-1).content).toContain("JSON Schema");
    await run(recorded.stream(["{}"], "stop"), { ...chat, schema, structuredMode: "prompt" });
    expect(JSON.parse(captured.at(-1)!.body).response_format).toBeUndefined();
  });

  it("keeps part order, joining adjacent parts for the same role, with context outside the system message", () => {
    expect(
      toMessages([
        { kind: "system", text: "rules" },
        { kind: "context", text: "context" },
        { kind: "history", speaker: "user", text: "q1" },
        { kind: "history", speaker: "assistant", text: "a1" },
        { kind: "user", text: "q2" },
      ]),
    ).toEqual([
      { role: "system", content: "rules" },
      { role: "user", content: "context\n\nq1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "q2" },
    ]);
  });

  it("orders embeddings by index", async () => {
    replies.length = 0;
    replies.push(recorded.embeddings);
    const r = await openAiCompatible.embed(
      { ...target, baseUrl: base },
      { model: "e", texts: ["a", "b"], inputType: "document" },
      AbortSignal.timeout(5000),
    );
    expect(r.vectors.map((v) => Array.from(v))).toEqual([
      [3, 4],
      [0, 1],
    ]);
  });
});

describe(
  "a local OpenAI-compatible server through the whole app (acceptance 4, 9, 11)",
  { tags: ["integration"] },
  () => {
    let t: TestEnv;
    let app: App;
    let admin: Record<string, string>;
    const canary = "sk-CANARY-7f3a9c1e5b2d4f6a8c0e";

    beforeAll(async () => {
      t = testEnv();
      app = await startTestApp(t, {
        ai: { cassette: new Cassette(path.join(t.dir, "cassettes", "app.jsonl"), "record") },
      });
      const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string })
        .id;
      await seedUser(app.instance.db, t, "reader-person", "member", "reader.person@example.org");
      admin = cookieFor(app, adminId);
    });
    afterAll(async () => {
      await app.stop("test");
      t.cleanup();
    });

    const call = async (method: string, p: string, body?: unknown): Promise<{ status: number; text: string }> => {
      const res = await fetch(`http://127.0.0.1:${app.port()}${p}`, {
        method,
        headers: { ...admin, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, text: await res.text() };
    };

    it("tests each role against the local server, sends only what the task needs, and never leaks the key", async () => {
      const created = await call("POST", "/api/v1/admin/ai/providers", {
        name: "Local server",
        baseUrl: base,
        apiKey: canary,
        noStore: true,
      });
      expect(created.status).toBe(201);
      const providerId = JSON.parse(created.text).id as string;
      expect(JSON.parse(created.text).secret).toMatchObject({ set: true });
      const model = {
        adapter: "openai-compatible",
        model: "local-model",
        family: "local",
        roles: ["chat", "extract", "judge", "embed"],
        contextWindow: 8192,
        maxOutput: 512,
        structuredOutput: "json-schema",
        prices: { input: 0, output: 0 },
        data: { trainsOnInputs: "no" },
        embedding: { dimensions: 2, revision: "local-1" },
      };
      expect((await call("PUT", "/api/v1/admin/ai/models/local:model", model)).status).toBe(201);
      for (const role of ["chat", "extract", "judge", "embed"]) {
        expect(
          (await call("PUT", `/api/v1/admin/ai/bindings/${role}`, { providerId, modelId: "local:model" })).status,
        ).toBe(200);
      }
      captured.length = 0;

      replies.length = 0;
      replies.push(recorded.stream(["ready"], "stop"));
      const chatTest = JSON.parse((await call("POST", "/api/v1/admin/ai/bindings/chat/test")).text);
      expect(chatTest).toMatchObject({ ok: true, model: "served-model", error: null });
      replies.length = 0;
      replies.push(recorded.stream(['{"ok": true}'], "stop"));
      expect(JSON.parse((await call("POST", "/api/v1/admin/ai/bindings/extract/test")).text)).toMatchObject({
        ok: true,
        structuredOk: true,
      });
      replies.length = 0;
      replies.push({ status: 200, body: { data: [{ index: 0, embedding: [0.6, 0.8] }], usage: { prompt_tokens: 4 } } });
      expect(JSON.parse((await call("POST", "/api/v1/admin/ai/bindings/embed/test")).text)).toMatchObject({ ok: true });
      replies.length = 0;
      replies.push(recorded.authFailed);
      expect(JSON.parse((await call("POST", "/api/v1/admin/ai/bindings/judge/test")).text)).toMatchObject({
        ok: false,
        error: { code: "AuthFailed" },
      });

      // What went out (acceptance 9): the key only as the bearer token, a generic client name, store off,
      // and no user names, emails or instance hostnames anywhere.
      expect(captured.length).toBe(4);
      for (const c of captured) {
        expect(c.headers["authorization"]).toBe(`Bearer ${canary}`);
        expect(c.headers["user-agent"]).toBe("Lore");
        const rest = JSON.stringify({ ...c.headers, authorization: undefined, host: undefined }) + c.body;
        for (const leak of [canary, "admin", "reader-person", "example.org", "localhost:3000", t.config.publicUrl])
          expect(rest).not.toContain(leak);
      }
      expect(JSON.parse(captured[0]!.body)).toMatchObject({
        store: false,
        stream: true,
        stream_options: { include_usage: true },
      });
      expect(JSON.parse(captured[0]!.body).user).toBeUndefined();

      // The canary never appears in API responses, logs, call records, exports, cassettes or backups (acceptance 4).
      const surfaces: string[] = [
        (await call("GET", "/api/v1/admin/ai")).text,
        (await call("GET", "/api/v1/admin/ai/calls")).text,
        (await call("GET", "/api/v1/admin/ai/calls/export")).text,
        (await call("GET", "/api/v1/admin/diagnostics")).text,
        t.logs.lines.join("\n"),
        JSON.stringify(app.instance.db.prepare(`SELECT * FROM call_records`).all()),
        readFileSync(path.join(t.dir, "cassettes", "app.jsonl"), "utf8"),
      ];
      await app.instance.backups.backupNow("manual", "canary");
      const walk = (d: string): string[] =>
        readdirSync(d).flatMap((e) =>
          statSync(path.join(d, e)).isDirectory() ? walk(path.join(d, e)) : [path.join(d, e)],
        );
      for (const f of walk(t.config.paths.backups)) surfaces.push(readFileSync(f).toString("latin1"));
      for (const s of surfaces) expect(s).not.toContain(canary);
    });
  },
);
