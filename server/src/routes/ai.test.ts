// SPDX-License-Identifier: AGPL-3.0-only
// Provider admin routes: setup confirms the budget (AI-23), binding needs a data-policy acknowledgement
// where the catalogue says so (AI-36), embed has no fallbacks (AI-32), and members cannot reach any of it.
import { afterEach, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { cookieFor, seedUser, startTestApp, testEnv, testOrigin, type TestEnv } from "../testing/harness.ts";
import { api, type Client } from "../testing/library.ts";

let t: TestEnv;
let app: App;
afterEach(async () => {
  await app.stop("test");
  t.cleanup();
});

describe("provider admin routes", { tags: ["integration"] }, () => {
  it("shows the default budget during setup and takes the admin's limit (AI-23)", async () => {
    t = testEnv({ LORE_SETUP_TOKEN: "s".repeat(32) });
    app = await startTestApp(t, { setup: "pending" });
    const c: Client = { app, headers: { origin: testOrigin } };
    const state = await api(c, "GET", "/api/v1/setup");
    expect(state.json.aiBudget).toEqual({ limit: 5, currency: "USD", period: "month" });
    const bad = await api(c, "POST", "/api/v1/setup", {
      setupToken: "s".repeat(32),
      username: "boss",
      password: "correct horse battery staple",
      aiMonthlyBudget: "lots",
    });
    expect(bad.status).toBe(400);
    const ok = await api(c, "POST", "/api/v1/setup", {
      setupToken: "s".repeat(32),
      username: "boss",
      password: "correct horse battery staple",
      aiMonthlyBudget: 2.5,
    });
    expect(ok.status).toBe(201);
    expect(app.ai.budgets.instance()).toMatchObject({ limit: 2.5, enabled: true });
  });

  it("seeds OpenRouter models that bind through an OpenRouter provider, with an acknowledgement", async () => {
    t = testEnv();
    app = await startTestApp(t);
    const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string })
      .id;
    const admin: Client = { app, headers: cookieFor(app, adminId) };
    const models = (await api(admin, "GET", "/api/v1/admin/ai/models")).json.items as {
      id: string;
      model: string;
      roles: string[];
      prices: { input: number | null; output: number | null };
      data: { trainsOnInputs: string };
    }[];
    const openRouter = models.filter((m) => m.id.startsWith("openrouter:"));
    expect(openRouter.map((m) => m.id).sort()).toEqual([
      "openrouter:anthropic/claude-haiku-5.5",
      "openrouter:anthropic/claude-sonnet-5.5",
      "openrouter:deepseek/deepseek-v4.1-flash",
      "openrouter:deepseek/deepseek-v4.1-flash-1214",
      "openrouter:google/gemini-4-hydrogen",
      "openrouter:openai/gpt-6-luna",
    ]);
    // Only Hydrogen declares enforced schemas, and the December DeepSeek Flash declares JSON mode; the
    // rest use prompt-only JSON. Hydrogen and DeepSeek Flash, which thinks unless told not to, declare reasoning.
    const caps = Object.fromEntries(
      (openRouter as unknown as { id: string; structuredOutput: string; reasoning: string[] | null }[]).map((m) => [
        m.id,
        [m.structuredOutput, m.reasoning !== null],
      ]),
    );
    expect(caps["openrouter:google/gemini-4-hydrogen"]).toEqual(["json-schema", true]);
    expect(caps["openrouter:deepseek/deepseek-v4.1-flash"]).toEqual(["prompt", true]);
    expect(caps["openrouter:deepseek/deepseek-v4.1-flash-1214"]).toEqual(["json-mode", true]);
    for (const [id, c] of Object.entries(caps))
      if (id !== "openrouter:google/gemini-4-hydrogen" && !id.startsWith("openrouter:deepseek/"))
        expect(c).toEqual(["prompt", false]);
    for (const m of openRouter) {
      expect(m.roles).toContain("chat");
      expect(m.prices.input).toBeGreaterThan(0);
      expect(m.prices.output).toBeGreaterThan(0);
      expect(m.data.trainsOnInputs).toBe("unknown");
    }
    const p = await api(admin, "POST", "/api/v1/admin/ai/providers", {
      name: "OpenRouter",
      baseUrl: "https://router.example.com/v1",
    });
    const modelId = "openrouter:google/gemini-4-hydrogen";
    const refused = await api(admin, "PUT", "/api/v1/admin/ai/bindings/chat", { providerId: p.json.id, modelId });
    expect(refused.json).toMatchObject({ code: "ai.data-ack-required" });
    const bound = await api(admin, "PUT", "/api/v1/admin/ai/bindings/chat", {
      providerId: p.json.id,
      modelId,
      acknowledgeDataPolicy: true,
    });
    expect(bound.status).toBe(200);
    // Ids hold a slash; the model route takes them URL-encoded.
    const edit = await api(admin, "PUT", `/api/v1/admin/ai/models/${encodeURIComponent(modelId)}`, {
      ...openRouter.find((m) => m.id === modelId),
      prices: { input: 1, output: 5 },
      defaultEffort: "low",
    });
    expect(edit.status).toBe(200);
    expect(edit.json.defaultEffort).toBe("low");
    for (const defaultEffort of ["", "x".repeat(21), 1]) {
      const bad = { ...edit.json, defaultEffort };
      const r = await api(admin, "PUT", `/api/v1/admin/ai/models/${encodeURIComponent(modelId)}`, bad);
      expect(r.status).toBe(400);
    }
    // Seeding again (every start does) keeps the admin's edit.
    app.ai.catalogue.seed();
    expect(app.ai.catalogue.get(modelId)).toMatchObject({ source: "admin", prices: { input: 1, output: 5 } });
  });

  it("records every provider, key, binding and budget change in the audit log, never the key (SRV-11)", async () => {
    t = testEnv();
    app = await startTestApp(t);
    const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string })
      .id;
    const admin: Client = { app, headers: cookieFor(app, adminId) };
    const at = "/api/v1/admin/ai";
    const p = await api(admin, "POST", `${at}/providers`, {
      name: "One",
      baseUrl: "https://one.example/v1",
      apiKey: "canary-key-1",
    });
    await api(admin, "PUT", `${at}/providers/${p.json.id}/secret`, { value: "canary-key-2" });
    const moved = await api(admin, "PATCH", `${at}/providers/${p.json.id}`, { baseUrl: "https://two.example/v1" });
    expect(moved.json.secret.set).toBe(false);
    await api(admin, "DELETE", `${at}/providers/${p.json.id}/secret`);
    await api(admin, "PUT", `${at}/bindings/chat`, {
      providerId: p.json.id,
      modelId: "openrouter:deepseek/deepseek-v4.1-flash-1214",
      acknowledgeDataPolicy: true,
    });
    await api(admin, "DELETE", `${at}/bindings/chat`);
    await api(admin, "PATCH", `${at}/budget`, { limit: 3 });
    const rows = app.instance.db
      .prepare(`SELECT action, admin_user_id, before, after FROM audit_events WHERE action LIKE 'ai.%' ORDER BY id`)
      .all() as { action: string; admin_user_id: string; before: string | null; after: string | null }[];
    expect(rows.map((r) => r.action)).toEqual([
      "ai.provider-create",
      "ai.key-set",
      "ai.provider-update",
      "ai.key-clear",
      "ai.binding",
      "ai.binding",
      "ai.budget",
    ]);
    expect(rows.every((r) => r.admin_user_id === adminId)).toBe(true);
    expect(rows[2]).toMatchObject({
      before: expect.stringContaining("one.example") as string,
      after: expect.stringContaining("two.example") as string,
    });
    expect(JSON.stringify(rows)).not.toContain("canary");
  });

  it("suggests DeepSeek Flash for conversations and preparing books, and binds nothing by itself", async () => {
    t = testEnv();
    app = await startTestApp(t);
    const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string })
      .id;
    const admin: Client = { app, headers: cookieFor(app, adminId) };
    const settings = async () => (await api(admin, "GET", "/api/v1/admin/ai")).json;
    const modelId = "openrouter:deepseek/deepseek-v4.1-flash-1214";

    // Another provider cannot serve OpenRouter's model names, so none is offered with the model.
    await api(admin, "POST", "/api/v1/admin/ai/providers", { name: "Other", baseUrl: "https://ai.example.org/v1" });
    const none = { providerId: null, modelId };
    expect((await settings()).suggested).toEqual({ chat: none, extract: none });

    const p = await api(admin, "POST", "/api/v1/admin/ai/providers", {
      name: "OpenRouter",
      baseUrl: "https://openrouter.ai/v1",
    });
    const viaOpenRouter = { providerId: p.json.id, modelId };
    const after = await settings();
    expect(after.suggested).toEqual({ chat: viaOpenRouter, extract: viaOpenRouter });
    expect(after.bindings).toEqual([]);

    // An admin who added the model under their own id before the seed had it gets that entry suggested.
    const entry = app.ai.catalogue.get(modelId)!;
    app.instance.db.prepare(`DELETE FROM ai_models WHERE id = ?`).run(modelId);
    app.ai.catalogue.put({ ...entry, id: "own-flash" });
    app.ai.catalogue.seed();
    expect((await settings()).suggested.chat).toEqual({ ...viaOpenRouter, modelId: "own-flash" });
  });

  it("requires an acknowledgement to bind a provider whose data notes need one, refuses embed fallbacks, and is admin-only", async () => {
    t = testEnv();
    app = await startTestApp(t);
    const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string })
      .id;
    const memberId = await seedUser(app.instance.db, t, "member");
    const admin: Client = { app, headers: cookieFor(app, adminId) };
    const member: Client = { app, headers: cookieFor(app, memberId) };

    expect((await api(member, "GET", "/api/v1/admin/ai")).status).toBe(403);
    const p = await api(admin, "POST", "/api/v1/admin/ai/providers", {
      name: "Hosted",
      baseUrl: "https://api.example.com/v1/",
      apiKey: "secret-value",
    });
    expect(p.status).toBe(201);
    expect(p.json.baseUrl).toBe("https://api.example.com/v1");
    expect(JSON.stringify(p.json)).not.toContain("secret-value");
    expect(
      (await api(admin, "POST", "/api/v1/admin/ai/providers", { name: "x", baseUrl: "https://user:pw@example.com" }))
        .status,
    ).toBe(400);

    // The seed's hosted entries are "opt-out": binding needs an explicit acknowledgement.
    const modelId = "openai-compatible:gemini-3.1-flash-lite";
    const refused = await api(admin, "PUT", "/api/v1/admin/ai/bindings/chat", { providerId: p.json.id, modelId });
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: "ai.data-ack-required", data: { trainsOnInputs: "opt-out" } });
    expect(app.ai.providers.binding("chat")).toBeUndefined();
    const bound = await api(admin, "PUT", "/api/v1/admin/ai/bindings/chat", {
      providerId: p.json.id,
      modelId,
      acknowledgeDataPolicy: true,
    });
    expect(bound.status).toBe(200);
    expect(app.ai.providers.get(p.json.id)!.dataAck).toMatchObject({ by: adminId });

    // A model must serve the role it is bound to; embed never has fallbacks (AI-32).
    expect(
      (await api(admin, "PUT", "/api/v1/admin/ai/bindings/embed", { providerId: p.json.id, modelId })).status,
    ).toBe(400);
    const embedFallback = await api(admin, "PUT", "/api/v1/admin/ai/bindings/embed", {
      providerId: null,
      modelId: "in-process:bge-small-en-v1.5",
      fallbacks: [{ providerId: null, modelId: "in-process:bge-small-en-v1.5" }],
    });
    expect(embedFallback.status).toBe(400);
    expect(
      (
        await api(admin, "PUT", "/api/v1/admin/ai/bindings/embed", {
          providerId: null,
          modelId: "in-process:bge-small-en-v1.5",
        })
      ).status,
    ).toBe(200);
    expect((await api(admin, "PUT", "/api/v1/admin/ai/models/in-process:bge-small-en-v1.5", {})).status).toBe(403);

    // A new endpoint needs a new acknowledgement.
    expect(
      (
        await api(admin, "PATCH", `/api/v1/admin/ai/providers/${p.json.id}`, {
          baseUrl: "https://other.example.com/v1",
        })
      ).status,
    ).toBe(200);
    expect(app.ai.providers.get(p.json.id)!.dataAck).toBeNull();

    // Catalogue entries: an embedding model must give its dimensions, and a model is listed once.
    const entry = {
      adapter: "openai-compatible",
      model: "gemini-3.1-flash-lite",
      roles: ["chat"],
      contextWindow: 1000,
      maxOutput: 100,
      prices: { input: 1, output: 1 },
    };
    const dup = await api(admin, "PUT", "/api/v1/admin/ai/models/my-copy", entry);
    expect(dup.status).toBe(400);
    expect(JSON.stringify(dup.json)).toContain("duplicate");
    const noDims = await api(admin, "PUT", "/api/v1/admin/ai/models/my-embed", {
      ...entry,
      model: "my-embed",
      roles: ["embed"],
    });
    expect(noDims.status).toBe(400);

    // A key sent over plain HTTP to another machine is flagged.
    await api(admin, "POST", "/api/v1/admin/ai/providers", {
      name: "Plain",
      baseUrl: "http://192.0.2.10:8080/v1",
      apiKey: "k",
    });
    const overview = await api(admin, "GET", "/api/v1/admin/ai");
    expect(JSON.stringify(overview.json.warnings)).toContain("plain HTTP");
  });
  it("lists call records by outcome, so refusals are not lost among successes (WEB-46, M28a review)", async () => {
    t = testEnv();
    app = await startTestApp(t);
    const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string })
      .id;
    const admin: Client = { app, headers: cookieFor(app, adminId) };
    app.ai.records.write({ role: "chat", purpose: "conversation", outcome: "BudgetExceeded" });
    for (let i = 0; i < 5; i++) app.ai.records.write({ role: "chat", purpose: "conversation", outcome: "ok" });
    app.ai.records.write({ role: "extract", purpose: "extraction", outcome: "CapReached" });
    const r = await api(admin, "GET", "/api/v1/admin/ai/calls?outcome=BudgetExceeded,CapReached&limit=10");
    expect(r.status).toBe(200);
    expect(r.json.items.map((c: { outcome: string }) => c.outcome)).toEqual(["CapReached", "BudgetExceeded"]);
    expect((await api(admin, "GET", "/api/v1/admin/ai/calls?outcome=bad;value")).status).toBe(400);
  });

  it("counts only localhost and loopback literals as this machine for the plain-HTTP warning", async () => {
    t = testEnv();
    app = await startTestApp(t);
    for (const [name, baseUrl] of [
      ["near", "http://127.0.0.1:1234/v1"],
      ["lookalike", "http://127.example.org/v1"],
    ] as const) {
      const p = app.ai.providers.create({ name, baseUrl });
      app.ai.providers.setSecret(p.id, "test-key");
    }
    const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string })
      .id;
    const overview = await api({ app, headers: cookieFor(app, adminId) }, "GET", "/api/v1/admin/ai");
    const w = JSON.stringify(overview.json.warnings);
    expect(w).toContain("provider lookalike sends its key over plain HTTP");
    expect(w).not.toContain("provider near");
  });
});
