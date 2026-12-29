// SPDX-License-Identifier: AGPL-3.0-only
// The provider layer with a fake adapter (ai-providers §10, acceptance 2, 3, 6, 8, 10): budgets and caps
// refuse before sending, parallel calls never overspend, spend survives a restart, retries and
// fallbacks follow AI-9 and AI-31, structured output is validated with one repair, and cassettes replay
// streams chunk by chunk with no network.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Instance } from "../instance.ts";
import { openTestInstance, seedUser, testEnv, type TestEnv } from "../testing/harness.ts";
import { chatModel, collect, fakeAi, FakeAdapter } from "../testing/ai.ts";
import { Cassette } from "./cassette.ts";
import { outputCap, thinkingAllowance } from "./layer.ts";
import { createAi } from "./service.ts";
import { AiError, CallCap, capSizes, SpendCap, type Part } from "./types.ts";

let t: TestEnv;
let instance: Instance;
const parts: Part[] = [
  { kind: "system", text: "You are terse.", cacheable: true },
  { kind: "user", text: "Say hello." },
];

beforeEach(async () => {
  t = testEnv();
  instance = await openTestInstance(t);
});
afterEach(() => {
  instance.close();
  t.cleanup();
});

const schema = {
  type: "object" as const,
  properties: { name: { type: "string" as const }, count: { type: "integer" as const, minimum: 0 } },
  required: ["name", "count"],
  additionalProperties: false,
};

const outcomes = (): string[] =>
  (instance.db.prepare(`SELECT outcome FROM call_records ORDER BY rowid`).all() as { outcome: string }[]).map(
    (r) => r.outcome,
  );

describe("provider layer", { tags: ["unit"] }, () => {
  it("streams deltas, usage and a normalised end, and records the call without content", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: "Hello there, reader." }];
    const { text, events } = await collect(
      ai.layer.stream({ role: "chat", purpose: "test", payerUserId: "u1" }, { parts, maxOutputTokens: 50 }),
    );
    expect(text).toBe("Hello there, reader.");
    expect(events.at(-1)).toEqual({ type: "end", finishReason: "stop", model: "chat-a" });
    expect(events.filter((e) => e.type === "delta").length).toBeGreaterThan(1);
    const rec = ai.records.list({})[0]!;
    expect(rec).toMatchObject({
      role: "chat",
      purpose: "test",
      payerUserId: "u1",
      model: "chat-a",
      outcome: "ok",
      finishReason: "stop",
    });
    expect(rec.actualCost).toBeGreaterThan(0);
    const raw = JSON.stringify(instance.db.prepare(`SELECT * FROM call_records`).all());
    expect(raw).not.toContain("Hello there");
    expect(raw).not.toContain("Say hello");
    // The caller's parts reach the adapter in order.
    expect(fake.chatCalls[0]!.parts.map((p) => p.text)).toEqual(["You are terse.", "Say hello."]);
  });

  it("refuses a call over budget before sending anything (RL3, AI-18)", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: "never" }];
    ai.catalogue.put(chatModel("fake:chat-a", { prices: { input: 1000, output: 1000 } }));
    ai.budgets.setInstance({ limit: 0.5 });
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 1000 })),
    ).rejects.toMatchObject({
      code: "BudgetExceeded",
    });
    expect(fake.chatCalls).toHaveLength(0);
    expect(outcomes()).toEqual(["BudgetExceeded"]);
    expect(ai.budgets.instance()).toMatchObject({ spent: 0, reserved: 0 });
  });

  it("refuses a model with unknown prices while the budget is on, and allows it when off", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: "ok" }];
    ai.catalogue.put(chatModel("fake:chat-a", { prices: { input: null, output: null } }));
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 })),
    ).rejects.toMatchObject({
      code: "BudgetExceeded",
    });
    expect(fake.chatCalls).toHaveLength(0);
    ai.budgets.setInstance({ enabled: false });
    await collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 }));
    expect(fake.chatCalls).toHaveLength(1);
  });

  it("refuses a call whose worst case would cross the job's spending cap, before sending it (ING-13, RL3)", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: "ok" }];
    // chat-a costs one unit per million tokens each way: 1,000 output tokens are 1,000 micro-units at worst.
    const roomy = new SpendCap(100_000);
    await collect(ai.layer.stream({ role: "chat", purpose: "test", spend: [roomy] }, { parts, maxOutputTokens: 1000 }));
    expect(roomy.spentMicros).toBeGreaterThan(0);
    const tight = new SpendCap(roomy.spentMicros + 500, roomy.spentMicros);
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test", spend: [tight] }, { parts, maxOutputTokens: 1000 })),
    ).rejects.toMatchObject({ code: "CapReached" });
    expect(fake.chatCalls).toHaveLength(1);
    expect(tight.spentMicros).toBe(roomy.spentMicros);
  });

  it("holds the shared job cap for calls in flight, so parallel calls cannot spend the same room (ING-13, RL3)", async () => {
    // From the M28a review: two parallel calls, each under its own worst case, together passed the cap.
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: "a".repeat(4000), delayMs: 20 }];
    const spend = new SpendCap(1500);
    const results = await Promise.allSettled(
      [1, 2].map(() =>
        collect(
          ai.layer.stream(
            { role: "chat", purpose: "test", spend: [spend] },
            { parts: [{ kind: "user", text: "x".repeat(400) }], maxOutputTokens: 1000 },
          ),
        ),
      ),
    );
    expect(spend.spentMicros).toBeLessThanOrEqual(1500);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(fake.chatCalls).toHaveLength(1);
    expect(spend.reservedMicros).toBe(0);
  });

  it("releases a call's hold on the job cap when the call fails", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ error: new AiError("Refused", "no", { transient: false }) }];
    const spend = new SpendCap(100_000);
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test", spend: [spend] }, { parts, maxOutputTokens: 1000 })),
    ).rejects.toMatchObject({ code: "Refused" });
    expect(spend.reservedMicros).toBe(0);
  });

  it("sends an approved job's calls only to the targets its approval pinned (ING-12)", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: "ok" }];
    const bound = ai.providers.binding("chat")!;
    const pinned = { chat: { providerId: "another-provider", modelId: bound.modelId } };
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "extraction", pinned }, { parts, maxOutputTokens: 10 })),
    ).rejects.toMatchObject({ code: "NotConfigured" });
    expect(fake.chatCalls).toHaveLength(0);
    const same = { chat: { providerId: bound.providerId, modelId: bound.modelId } };
    await collect(
      ai.layer.stream({ role: "chat", purpose: "extraction", pinned: same }, { parts, maxOutputTokens: 10 }),
    );
    expect(fake.chatCalls).toHaveLength(1);
  });

  it("does not try a fallback the approval did not pin", async () => {
    const { ai, fake } = fakeAi(instance, t);
    const bound = ai.providers.binding("chat")!;
    ai.catalogue.put(chatModel("fake:chat-b"));
    ai.providers.bind(
      {
        role: "chat",
        providerId: bound.providerId,
        modelId: bound.modelId,
        fallbacks: [{ providerId: bound.providerId, modelId: "fake:chat-b" }],
      },
      null,
    );
    fake.script = [{ error: new AiError("Unavailable", "down", { transient: false }) }, { text: "ok" }];
    const pinned = { chat: { providerId: bound.providerId, modelId: bound.modelId, fallbacks: [] } };
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "extraction", pinned }, { parts, maxOutputTokens: 10 })),
    ).rejects.toMatchObject({ code: "Unavailable" });
    expect(fake.chatCalls).toHaveLength(1);
  });

  it("holds an in-flight call's worst case against the job's cap, so parallel steps cannot overshoot it (ING-13)", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: "ok" }, { text: "ok" }];
    // Room for one worst case (about 1,000 micro-units) but not two.
    const cap = new SpendCap(1_600);
    const first = ai.layer.stream({ role: "chat", purpose: "test", spend: [cap] }, { parts, maxOutputTokens: 1000 });
    const it1 = first[Symbol.asyncIterator]();
    await it1.next();
    expect(cap.reservedMicros).toBeGreaterThan(0);
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test", spend: [cap] }, { parts, maxOutputTokens: 1000 })),
    ).rejects.toMatchObject({ code: "CapReached" });
    while (!(await it1.next()).done);
    // Settled: the hold is released and only what was spent remains.
    expect(cap.reservedMicros).toBe(0);
    expect(cap.spentMicros).toBeGreaterThan(0);
    expect(fake.chatCalls).toHaveLength(1);
  });

  it("enforces process, job and turn caps before sending (AI-20)", async () => {
    const script = fakeAi(instance, t, { processCap: capSizes.script });
    script.fake.script = [{ text: "ok" }];
    await expect(
      collect(script.ai.layer.stream({ role: "chat", purpose: "eval" }, { parts, maxOutputTokens: 10 })),
    ).rejects.toMatchObject({
      code: "CapReached",
    });
    expect(script.fake.chatCalls).toHaveLength(0);

    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: "ok" }];
    const turn = new CallCap("turn", 2);
    for (let i = 0; i < 2; i++)
      await collect(
        ai.layer.stream({ role: "chat", purpose: "conversation", caps: [turn] }, { parts, maxOutputTokens: 10 }),
      );
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "conversation", caps: [turn] }, { parts, maxOutputTokens: 10 })),
    ).rejects.toMatchObject({ code: "CapReached" });
    expect(fake.chatCalls).toHaveLength(2);
    expect(capSizes.job(10)).toBe(30);
    expect(capSizes.turn).toBe(4);
  });

  it("never overspends with parallel calls, and spend survives a restart (AI-17, AI-18)", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: "ok", delayMs: 20 }];
    // Worst case per call: about 1,000 output tokens at 1 unit per million, plus input: just over 0.001.
    ai.budgets.setInstance({ limit: 0.0035 });
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 1000 })),
      ),
    );
    const ok = results.filter((r) => r.status === "fulfilled").length;
    expect(ok).toBe(3);
    expect(
      results.filter((r) => r.status === "rejected").every((r) => (r.reason as AiError).code === "BudgetExceeded"),
    ).toBe(true);
    expect(fake.chatCalls).toHaveLength(3);
    const before = ai.budgets.instance();
    expect(before.reserved).toBe(0);
    expect(before.spent).toBeGreaterThan(0);
    expect(before.spent).toBeLessThanOrEqual(before.limit);

    instance.close();
    instance = await openTestInstance(t);
    const again = fakeAi(instance, t);
    expect(again.ai.budgets.instance().spent).toBe(before.spent);
  });

  it("starts a new budget period each month", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: "ok" }];
    await collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 }));
    expect(ai.budgets.instance().spent).toBeGreaterThan(0);
    t.clock.set("2026-04-01T00:00:01Z");
    expect(ai.budgets.instance()).toMatchObject({ spent: 0, periodStart: "2026-04-01T00:00:00.000Z" });
  });

  it("retries transient failures with backoff, recording each attempt (AI-9)", async () => {
    const waits: number[] = [];
    const { ai, fake } = fakeAi(instance, t, { sleep: async (ms) => void waits.push(ms) });
    fake.script = [
      { error: new AiError("RateLimited", "slow down", { retryAfterMs: 2000 }) },
      { error: new AiError("Unavailable", "503") },
      { text: "finally" },
    ];
    const { text } = await collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 }));
    expect(text).toBe("finally");
    expect(waits).toEqual([2000, 1000]);
    const recs = ai.records.list({}).reverse();
    expect(recs.map((r) => r.outcome)).toEqual(["RateLimited", "Unavailable", "ok"]);
    expect(recs[1]!.retryOf).toBe(recs[0]!.id);
    expect(recs[2]!.retryOf).toBe(recs[1]!.id);
  });

  it("falls back only after availability errors, and records the model that answered (AI-31, acceptance 8)", async () => {
    const primary = new FakeAdapter();
    const { ai, providerId } = fakeAi(instance, t, { fake: primary });
    ai.catalogue.put(chatModel("fake:chat-b", { family: "other" }));
    ai.providers.bind(
      { role: "chat", providerId, modelId: "fake:chat-a", fallbacks: [{ providerId, modelId: "fake:chat-b" }] },
      null,
    );

    primary.script = [
      { error: new AiError("Unavailable", "down") },
      { error: new AiError("Unavailable", "down") },
      { error: new AiError("Unavailable", "down") },
      { text: "from b", model: "chat-b" },
    ];
    const r = await collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 }));
    expect(r.text).toBe("from b");
    expect(r.events.at(-1)).toMatchObject({ type: "end", model: "chat-b" });
    expect(primary.chatCalls.map((c) => c.model)).toEqual(["chat-a", "chat-a", "chat-a", "chat-b"]);
    const recs = ai.records.list({}).reverse();
    expect(recs.at(-1)).toMatchObject({ model: "chat-b", outcome: "ok" });
    expect(recs.at(-1)!.fallbackFrom).toBe(recs[2]!.id);

    // Never after Refused.
    primary.chatCalls = [];
    primary.script = [{ error: new AiError("Refused", "no", { transient: false }) }, { text: "should not" }];
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 })),
    ).rejects.toMatchObject({
      code: "Refused",
    });
    expect(primary.chatCalls).toHaveLength(1);

    // Never after BudgetExceeded: the fallback is not tried and nothing is sent.
    primary.chatCalls = [];
    primary.script = [{ text: "should not" }];
    ai.catalogue.put(chatModel("fake:chat-a", { prices: { input: 1e6, output: 1e6 } }));
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 })),
    ).rejects.toMatchObject({
      code: "BudgetExceeded",
    });
    expect(primary.chatCalls).toHaveLength(0);
  });

  it("turns a length cut-off into Truncated with the partial text, and a filter into Refused (AI-33)", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: "The beginning of a long", finish: "length" }];
    const err = await collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 5 })).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AiError);
    expect(err).toMatchObject({ code: "Truncated", partial: "The beginning of a long" });
    fake.script = [{ text: "", finish: "refused" }];
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 5 })),
    ).rejects.toMatchObject({ code: "Refused" });
    expect(outcomes()).toEqual(["Truncated", "Refused"]);
  });

  it("reports NotConfigured for an unbound role, and never needs a binding to exist (RL1, acceptance 10)", async () => {
    const { ai } = fakeAi(instance, t);
    ai.providers.unbind("chat");
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 5 })),
    ).rejects.toMatchObject({
      code: "NotConfigured",
    });
    expect(ai.layer.available("chat")).toMatchObject({ ok: false });
    // The embed role falls back to the bundled model's catalogue entry, which reports why it cannot run here.
    expect(ai.layer.capabilities("embed").model).toBe("bge-small-en-v1.5");
    expect(ai.layer.available("embed")).toMatchObject({ ok: false });
  });

  it("refuses a provider whose data notes need acknowledging until an admin does (AI-36)", async () => {
    const { ai, fake, providerId } = fakeAi(instance, t);
    fake.script = [{ text: "ok" }];
    ai.catalogue.put(
      chatModel("fake:chat-a", { data: { trainsOnInputs: "unknown", retention: null, checkedAt: null } }),
    );
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 5 })),
    ).rejects.toMatchObject({
      code: "PolicyBlocked",
    });
    expect(fake.chatCalls).toHaveLength(0);
    ai.providers.acknowledgeData(providerId, await seedUser(instance.db, t, "admin", "admin"));
    await collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 5 }));
    expect(fake.chatCalls).toHaveLength(1);
  });
});

describe("structured output (AI-5, acceptance 6)", { tags: ["unit"] }, () => {
  it("validates the result, makes one recorded repair attempt, then fails with SchemaInvalid", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: '{"name": "x", "count": -1}' }, { text: '```json\n{"name": "x", "count": 2}\n```' }];
    const r = await ai.layer.structured({ role: "extract", purpose: "test" }, { parts, schema, maxOutputTokens: 100 });
    expect(r.value).toEqual({ name: "x", count: 2 });
    expect(fake.chatCalls).toHaveLength(2);
    expect(fake.chatCalls[0]!.structuredMode).toBe("json-schema");
    expect(fake.chatCalls[1]!.parts.at(-1)!.text).toContain("$.count: below 0");
    expect(outcomes()).toEqual(["ok", "ok"]);

    fake.script = [{ text: "not json" }];
    await expect(
      ai.layer.structured({ role: "extract", purpose: "test" }, { parts, schema, maxOutputTokens: 100 }),
    ).rejects.toMatchObject({
      code: "SchemaInvalid",
    });
    expect(fake.chatCalls).toHaveLength(4);
  });

  it("returns a reply that fits the caller's looser schema without a repair call", async () => {
    const { ai, fake } = fakeAi(instance, t);
    const accept = { type: "object" as const, properties: {} };
    fake.script = [{ text: '{"name": "x", "count": -1}' }];
    const req = { parts, schema, accept, maxOutputTokens: 100 };
    const r = await ai.layer.structured({ role: "extract", purpose: "test" }, req);
    expect(r.value).toEqual({ name: "x", count: -1 });
    expect(fake.chatCalls).toHaveLength(1);
    // A reply that fits neither is still repaired.
    fake.script = [{ text: "not json" }, { text: '{"name": "x", "count": 2}' }];
    expect((await ai.layer.structured({ role: "extract", purpose: "test" }, req)).value).toEqual({
      name: "x",
      count: 2,
    });
  });

  it("refuses schemas outside the portable subset", async () => {
    const { ai } = fakeAi(instance, t);
    const bad = { type: "object", properties: { a: { $ref: "#" } } } as unknown as typeof schema;
    await expect(
      ai.layer.structured({ role: "extract", purpose: "test" }, { parts, schema: bad, maxOutputTokens: 10 }),
    ).rejects.toThrow(/portable subset/);
  });

  it("runs the judge role under its own binding", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: '{"name": "judge", "count": 1}' }];
    const r = await ai.layer.judge<{ name: string }>({ purpose: "eval" }, { parts, schema, maxOutputTokens: 50 });
    expect(r.value.name).toBe("judge");
    expect(ai.records.list({})[0]!.role).toBe("judge");
  });
});

describe("provider layer edge cases (self-review)", { tags: ["unit"] }, () => {
  it("gives scripts a process cap of zero unless they pass one (AI-20)", async () => {
    const fake = new FakeAdapter();
    fake.script = [{ text: "ok" }];
    const ai = createAi(
      { db: instance.db, clock: t.clock, ids: t.ids, log: t.logs.log, secrets: instance.secrets, modelsDir: t.dir },
      { adapters: { "openai-compatible": fake } },
    );
    const p = ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
    ai.catalogue.put(chatModel("fake:chat-a"));
    ai.providers.bind({ role: "chat", providerId: p.id, modelId: "fake:chat-a" }, null);
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "eval" }, { parts, maxOutputTokens: 10 })),
    ).rejects.toMatchObject({ code: "CapReached" });
    expect(fake.chatCalls).toHaveLength(0);
  });

  it("reports an unusable primary instead of quietly using a fallback (AI-31)", async () => {
    const { ai, providerId, fake } = fakeAi(instance, t);
    fake.script = [{ text: "from b" }];
    ai.catalogue.put(chatModel("fake:chat-b"));
    const other = ai.providers.create({ name: "off", baseUrl: "http://127.0.0.1:9/v1" });
    ai.providers.bind(
      {
        role: "chat",
        providerId: other.id,
        modelId: "fake:chat-a",
        fallbacks: [{ providerId, modelId: "fake:chat-b" }],
      },
      null,
    );
    ai.providers.update(other.id, { enabled: false });
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 })),
    ).rejects.toMatchObject({ code: "NotConfigured" });
    expect(fake.chatCalls).toHaveLength(0);
  });

  it("skips a fallback the data policy blocks and keeps the primary's error", async () => {
    const { ai, providerId, fake } = fakeAi(instance, t);
    ai.catalogue.put(
      chatModel("fake:chat-b", { data: { trainsOnInputs: "opt-out", retention: null, checkedAt: null } }),
    );
    const other = ai.providers.create({ name: "unacknowledged", baseUrl: "http://127.0.0.1:9/v1" });
    ai.providers.setSecret(other.id, "k");
    ai.providers.bind(
      {
        role: "chat",
        providerId,
        modelId: "fake:chat-a",
        fallbacks: [{ providerId: other.id, modelId: "fake:chat-b" }],
      },
      null,
    );
    fake.script = [{ error: new AiError("Unavailable", "down") }];
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 })),
    ).rejects.toMatchObject({ code: "Unavailable" });
    expect(fake.chatCalls.every((c) => c.model === "chat-a")).toBe(true);
  });

  it("stops at once when the caller aborts: no retry, no fallback", async () => {
    const { ai, fake } = fakeAi(instance, t);
    const ac = new AbortController();
    fake.script = [{ text: "slow", delayMs: 50 }];
    const run = collect(
      ai.layer.stream({ role: "chat", purpose: "test", signal: ac.signal }, { parts, maxOutputTokens: 10 }),
    );
    setTimeout(() => ac.abort(), 5);
    await expect(run).rejects.toBeInstanceOf(AiError);
    expect(fake.chatCalls).toHaveLength(1);
    // The request had reached the provider, which may bill it: it counts at its input estimate (D27).
    expect(ai.budgets.instance().reserved).toBe(0);
    expect(ai.budgets.instance().spent).toBeGreaterThan(0);
  });

  it("counts a thinking model's stopped answer at its whole reservation, since its thinking is billed unseen", async () => {
    const { ai, fake } = fakeAi(instance, t);
    ai.catalogue.put(chatModel("fake:chat-a", { reasoning: ["low", "high"] }));
    const micros = (): { spent: number; reserved: number } =>
      instance.db
        .prepare(`SELECT spent_micros AS spent, reserved_micros AS reserved FROM budgets WHERE scope = 'instance'`)
        .get() as { spent: number; reserved: number };
    /** Ask, stop as told, and return what was held for the call and what it was settled at. */
    const stopped = async (when: "thinking" | "answering"): Promise<{ held: number; charged: number }> => {
      const ac = new AbortController();
      fake.script = [when === "thinking" ? { text: "x", delayMs: 40 } : { text: "slow answer", chunkDelayMs: 5 }];
      const before = micros();
      let held = 0;
      let deltas = 0;
      if (when === "thinking")
        setTimeout(() => {
          held = micros().reserved - before.reserved;
          ac.abort();
        }, 10);
      const run = (async () => {
        for await (const e of ai.layer.stream(
          { role: "chat", purpose: "test", signal: ac.signal },
          { parts, maxOutputTokens: 500 },
        ))
          if (e.type === "delta" && deltas++ === 0) {
            held = micros().reserved - before.reserved;
            ac.abort();
          }
      })();
      await expect(run).rejects.toBeInstanceOf(AiError);
      expect(deltas > 0, when).toBe(when === "answering");
      expect(micros().reserved).toBe(before.reserved);
      return { held, charged: micros().spent - before.spent };
    };
    for (const when of ["answering", "thinking"] as const) {
      const { held, charged } = await stopped(when);
      // The input and the whole output allowance: more than the 500 output tokens alone.
      expect(held, when).toBeGreaterThan(500);
      expect(charged, when).toBe(held);
    }

    // An answer that finishes reports its usage, and counts at that.
    fake.script = [{ text: "done" }];
    const start = micros().spent;
    await collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 500 }));
    expect(micros().spent - start).toBeLessThan(500);

    // What a stopped answer took is gone for the next question.
    const { held } = await stopped("answering");
    ai.budgets.setInstance({ limit: (micros().spent + held - 1) / 1_000_000, enabled: true });
    const calls = fake.chatCalls.length;
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 500 })),
    ).rejects.toMatchObject({ code: "BudgetExceeded" });
    expect(fake.chatCalls).toHaveLength(calls);
  });

  it("never sends a queued call or a key to an address the provider was moved to (AI-29)", async () => {
    const { ai, fake, providerId } = fakeAi(instance, t);
    ai.providers.bind({ role: "chat", providerId, modelId: "fake:chat-a", settings: { maxConcurrent: 1 } }, null);
    fake.script = [{ text: "one", delayMs: 30 }];
    const ask = (): Promise<unknown> =>
      collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 }));
    const first = ask();
    const queued = ask();
    await new Promise((r) => setTimeout(r, 5));
    ai.providers.update(providerId, { baseUrl: "http://elsewhere.example/v1" });
    await first;
    await expect(queued).rejects.toMatchObject({ code: "NotConfigured" });
    expect(fake.targets).toHaveLength(1);
    expect(ai.providers.view(providerId)!.secret.set).toBe(false);
    // The same server at another path keeps its key.
    ai.providers.setSecret(providerId, "new-key");
    ai.providers.update(providerId, { baseUrl: "http://elsewhere.example/v2" });
    expect(ai.providers.view(providerId)!.secret.set).toBe(true);
  });

  it("counts a failed call that never reached the provider as free, one that did at its input estimate", async () => {
    const { ai, fake } = fakeAi(instance, t, { retry: { retries: 0, baseMs: 1, maxMs: 1 } });
    fake.script = [{ error: new AiError("Unavailable", "no route", { notSent: true, transient: false }) }];
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 })),
    ).rejects.toBeInstanceOf(AiError);
    expect(ai.budgets.instance().spent).toBe(0);
    fake.script = [{ error: new AiError("Unavailable", "server error", { transient: false }) }];
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 })),
    ).rejects.toBeInstanceOf(AiError);
    expect(ai.budgets.instance().spent).toBeGreaterThan(0);
  });

  it("prices the schema framing the adapter adds, not only the caller's parts (RL3)", async () => {
    const { ai, providerId, fake } = fakeAi(instance, t);
    const big = {
      ...schema,
      properties: { ...schema.properties, name: { type: "string" as const, description: "x".repeat(3000) } },
    };
    fake.script = [{ text: '{"name": "x", "count": 1}' }];
    const estimated = (): number =>
      (
        instance.db.prepare(`SELECT estimated_micros AS e FROM call_records ORDER BY rowid DESC LIMIT 1`).get() as {
          e: number;
        }
      ).e;
    await ai.layer.structured({ role: "extract", purpose: "test" }, { parts, schema, maxOutputTokens: 20 });
    const small = estimated();
    await ai.layer.structured({ role: "extract", purpose: "test" }, { parts, schema: big, maxOutputTokens: 20 });
    // Sent as a response format (json-schema) or as an instruction (prompt-only), the schema is input.
    expect(estimated() - small).toBeGreaterThanOrEqual(900);
    ai.catalogue.put(chatModel("fake:chat-p", { structuredOutput: "prompt" }));
    ai.providers.bind({ role: "extract", providerId, modelId: "fake:chat-p" }, null);
    await ai.layer.structured({ role: "extract", purpose: "test" }, { parts, schema: big, maxOutputTokens: 20 });
    expect(estimated() - small).toBeGreaterThanOrEqual(900);
    expect(fake.chatCalls.at(-1)!.parts).toHaveLength(parts.length);
  });

  it("links a repair to its own call when two structured calls interleave (AI-24)", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.respond = (req) => {
      const text = req.parts.map((p) => p.text).join(" ");
      if (text.includes("call A")) return { text: '{"name": "a", "count": 1}', delayMs: 5 };
      if (text.includes("did not match")) return { text: '{"name": "b", "count": 2}' };
      return { text: '{"name": "b", "count": -1}', delayMs: 30 };
    };
    const call = (who: string) =>
      ai.layer.structured(
        { role: "extract", purpose: "test" },
        { parts: [...parts, { kind: "user", text: `call ${who}` }], schema, maxOutputTokens: 50 },
      );
    const b = call("B");
    const a = call("A");
    await Promise.all([a, b]);
    const recs = instance.db.prepare(`SELECT id, retry_of AS retryOf FROM call_records ORDER BY rowid`).all() as {
      id: string;
      retryOf: string | null;
    }[];
    // A answered first, then B, then B's repair, which must name B's call.
    expect(recs).toHaveLength(3);
    expect(recs[2]!.retryOf).toBe(recs[1]!.id);
  });

  it("caps output at the binding's maxOutputTokens and treats an empty reply as a failure", async () => {
    const { ai, providerId, fake } = fakeAi(instance, t);
    ai.providers.bind({ role: "chat", providerId, modelId: "fake:chat-a", settings: { maxOutputTokens: 20 } }, null);
    fake.script = [{ text: "ok" }];
    await collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 500 }));
    expect(fake.chatCalls[0]!.maxOutputTokens).toBe(20);

    fake.chatCalls = [];
    fake.script = [{ text: "" }];
    await expect(
      collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 })),
    ).rejects.toMatchObject({ code: "Unavailable", transient: false });
    expect(fake.chatCalls).toHaveLength(1);
  });

  it("adds a thinking allowance for reasoning models, within the binding's cap (M14 live check)", async () => {
    const { ai, providerId, fake } = fakeAi(instance, t);
    ai.catalogue.put(chatModel("fake:thinker", { maxOutput: 65_536 }));
    // Effort set on the binding: the answer's 800 plus 1024 for low effort, under the binding's 2048.
    ai.providers.bind(
      {
        role: "chat",
        providerId,
        modelId: "fake:thinker",
        settings: { reasoningEffort: "low", maxOutputTokens: 2048 },
      },
      null,
    );
    fake.script = [{ text: "ok" }];
    await collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 800 }));
    expect(fake.chatCalls[0]!.maxOutputTokens).toBe(1824);
    expect(fake.chatCalls[0]!.settings).toEqual({ reasoningEffort: "low" });
    // The binding's cap bounds the total, thinking included.
    ai.providers.bind(
      {
        role: "chat",
        providerId,
        modelId: "fake:thinker",
        settings: { reasoningEffort: "high", maxOutputTokens: 2048 },
      },
      null,
    );
    await collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 800 }));
    expect(fake.chatCalls[1]!.maxOutputTokens).toBe(2048);
    // The provider test's tiny reply leaves room to think.
    const r = await ai.layer.test("chat", undefined);
    expect(r.ok).toBe(true);
    expect(fake.chatCalls[2]!.maxOutputTokens).toBe(2048);
  });

  it("sizes the cap by catalogue reasoning settings and leaves plain models alone", () => {
    const plain = { ...chatModel("x:plain", { maxOutput: 65_536 }), source: "seed" as const, asOf: "2026-12-01" };
    expect(outputCap(plain, {}, 800)).toBe(800);
    expect(outputCap({ ...plain, reasoning: ["low", "high"] }, {}, 800)).toBe(800 + thinkingAllowance["medium"]!);
    expect(outputCap({ ...plain, reasoning: ["none", "low"] }, { reasoningEffort: "none" }, 800)).toBe(800);
    expect(outputCap({ ...plain, maxOutput: 1000 }, { reasoningEffort: "low" }, 800)).toBe(1000);
  });

  it("keeps the seeded DeepSeek Flash from spending its answer on thinking, also on an instance seeded before it was marked as reasoning", async () => {
    const { ai, fake, providerId } = fakeAi(instance, t);
    const id = "openrouter:deepseek/deepseek-v4.1-flash";
    // An instance seeded before the fix holds the entry without reasoning; the next start refreshes it.
    const row = instance.db.prepare(`SELECT entry FROM ai_models WHERE id = ?`).get(id) as { entry: string };
    const stale = { ...(JSON.parse(row.entry) as Record<string, unknown>), reasoning: null };
    instance.db.prepare(`UPDATE ai_models SET entry = ? WHERE id = ?`).run(JSON.stringify(stale), id);
    ai.catalogue.seed();
    expect(ai.catalogue.get(id)).toMatchObject({ source: "seed", reasoning: ["none", "low", "high"] });
    // An admin's edit of a seeded entry survives the refresh.
    const seeded = ai.catalogue.get(id)!;
    ai.catalogue.put({ ...seeded, reasoning: null });
    ai.catalogue.seed();
    expect(ai.catalogue.get(id)).toMatchObject({ source: "admin", reasoning: null });
    ai.catalogue.put(seeded);
    // An extraction call's 4000-token answer cap reaches the provider and thinking is
    // off by the entry's default effort, not at the provider's own (high); the binding can still turn it on.
    ai.providers.acknowledgeData(providerId, await seedUser(instance.db, t, "admin", "admin"));
    ai.providers.bind({ role: "extract", providerId, modelId: id }, null);
    fake.script = [{ text: '{"name": "x", "count": 2}' }];
    await ai.layer.structured({ role: "extract", purpose: "test" }, { parts, schema, maxOutputTokens: 4000 });
    expect(fake.chatCalls.at(-1)!.maxOutputTokens).toBe(4000);
    expect(fake.chatCalls.at(-1)!.settings.reasoningEffort).toBe("none");
    ai.providers.bind({ role: "extract", providerId, modelId: id, settings: { reasoningEffort: "high" } }, null);
    fake.script = [{ text: '{"name": "x", "count": 2}' }];
    await ai.layer.structured({ role: "extract", purpose: "test" }, { parts, schema, maxOutputTokens: 4000 });
    expect(fake.chatCalls.at(-1)!.maxOutputTokens).toBe(4000 + thinkingAllowance["high"]!);
    expect(fake.chatCalls.at(-1)!.settings.reasoningEffort).toBe("high");
  });

  it("skips a seed entry whose model an admin added under another id, and seeds the rest", () => {
    const { ai } = fakeAi(instance, t);
    const seedId = "openrouter:google/gemini-4-hydrogen";
    const seeded = ai.catalogue.get(seedId)!;
    // An instance where the admin added that model under their own id before the seed had it.
    instance.db.prepare(`DELETE FROM ai_models WHERE id LIKE 'openrouter:%'`).run();
    const own = ai.catalogue.put({ ...seeded, id: "openrouter-gemini-4-hydrogen", prices: { input: 9, output: 9 } });
    expect(() => ai.catalogue.seed()).not.toThrow();
    expect(ai.catalogue.get(own.id)).toEqual(own);
    expect(ai.catalogue.get(seedId)).toBeUndefined();
    const rows = instance.db
      .prepare(`SELECT id FROM ai_models WHERE adapter = ? AND model = ?`)
      .all(seeded.adapter, seeded.model) as { id: string }[];
    expect(rows.map((r) => r.id)).toEqual([own.id]);
    expect(ai.catalogue.get("openrouter:deepseek/deepseek-v4.1-flash")).toMatchObject({ source: "seed" });
    expect(ai.catalogue.get("openrouter:openai/gpt-6-luna")).toMatchObject({ source: "seed" });
  });

  it("records a repair as a retry of the call it repairs", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: '{"name": "x", "count": -1}' }, { text: '{"name": "x", "count": 2}' }];
    await ai.layer.structured({ role: "extract", purpose: "test" }, { parts, schema, maxOutputTokens: 100 });
    const [first, second] = ai.records.list({}).reverse();
    expect(second!.retryOf).toBe(first!.id);
  });

  it("still counts the spend of a call that settles after its reservation expired", () => {
    const { ai } = fakeAi(instance, t);
    const id = ai.budgets.reserve(1000, "test");
    expect(ai.budgets.instance().reserved).toBeCloseTo(0.001);
    t.clock.advance(2 * 3600 * 1000);
    expect(ai.budgets.instance().reserved).toBe(0);
    ai.budgets.settle(id, 700);
    expect(ai.budgets.instance()).toMatchObject({ reserved: 0, spent: 0.0007 });
    ai.budgets.settle(id, 700);
    expect(ai.budgets.instance().spent).toBe(0.0007);
  });

  it("replays recorded errors as they were, and misses once the recorded answers run out", async () => {
    const file = path.join(t.dir, "cassettes", "errors.jsonl");
    const rec = fakeAi(instance, t, {
      cassette: new Cassette(file, "record"),
      retry: { retries: 0, baseMs: 1, maxMs: 1 },
    });
    rec.fake.script = [{ error: new AiError("RateLimited", "slow down", { retryAfterMs: 1000 }) }];
    await expect(
      collect(rec.ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 })),
    ).rejects.toMatchObject({ code: "RateLimited" });
    const rep = fakeAi(instance, t, {
      cassette: new Cassette(file, "replay"),
      retry: { retries: 0, baseMs: 1, maxMs: 1 },
    });
    await expect(
      collect(rep.ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 })),
    ).rejects.toMatchObject({ code: "RateLimited", transient: true, retryAfterMs: 1000 });
    await expect(
      collect(rep.ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 10 })),
    ).rejects.toMatchObject({ code: "ReplayMiss" });
  });
});

describe("cassettes (AI-26, acceptance 3)", { tags: ["unit"] }, () => {
  it("replays a recorded stream chunk by chunk with no network, free, and misses on a changed request", async () => {
    const file = path.join(t.dir, "cassettes", "chat.jsonl");
    const rec = fakeAi(instance, t, { cassette: new Cassette(file, "record") });
    rec.fake.script = [{ text: "A recorded answer in chunks." }];
    const recorded = await collect(
      rec.ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 50 }),
    );
    const spentAfterRecord = rec.ai.budgets.instance().spent;
    expect(spentAfterRecord).toBeGreaterThan(0);
    // The cassette holds no key and no base URL (AI-27).
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("test-key");
    expect(text).not.toContain("127.0.0.1");

    const network = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("replay must not touch the network");
    });
    try {
      const never = new FakeAdapter();
      never.stream = () => {
        throw new Error("replay must not call the adapter");
      };
      // A process cap of zero: replay does not count against caps or budgets.
      const rep = fakeAi(instance, t, { fake: never, cassette: new Cassette(file, "replay"), processCap: 0 });
      const replayed = await collect(
        rep.ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 50 }),
      );
      expect(replayed.events).toEqual(recorded.events);
      expect(rep.ai.budgets.instance().spent).toBe(spentAfterRecord);
      expect(rep.ai.records.list({})[0]).toMatchObject({ replayed: true, outcome: "ok", actualCost: 0 });

      const changed: Part[] = [...parts.slice(0, 1), { kind: "user", text: "Say goodbye." }];
      await expect(
        collect(rep.ai.layer.stream({ role: "chat", purpose: "test" }, { parts: changed, maxOutputTokens: 50 })),
      ).rejects.toMatchObject({
        code: "ReplayMiss",
      });
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  });

  it("records and replays embeddings", async () => {
    const file = path.join(t.dir, "cassettes", "embed.jsonl");
    const rec = fakeAi(instance, t, { cassette: new Cassette(file, "record") });
    rec.ai.catalogue.put(
      chatModel("fake:embed", {
        roles: ["embed"],
        embedding: { dimensions: 8, normalisation: "l2", revision: "r1", maxInputTokens: 512 },
      }),
    );
    rec.ai.providers.bind({ role: "embed", providerId: rec.providerId, modelId: "fake:embed" }, null);
    const a = await rec.ai.layer.embed({ purpose: "test" }, { texts: ["one", "two"], inputType: "document" });
    const rep = fakeAi(instance, t, { cassette: new Cassette(file, "replay") });
    rep.ai.providers.bind({ role: "embed", providerId: rep.providerId, modelId: "fake:embed" }, null);
    const b = await rep.ai.layer.embed({ purpose: "test" }, { texts: ["one", "two"], inputType: "document" });
    expect(b.spaceId).toBe("openai-compatible:embed@r1");
    expect(b.vectors.map((v) => Array.from(v))).toEqual(a.vectors.map((v) => Array.from(v)));
    expect(rep.fake.embedCalls).toHaveLength(0);
  });
});

describe("estimates and token counts (AI-15, AI-21)", { tags: ["unit"] }, () => {
  it("prices a plan as a range and reports unknown prices, never as zero", async () => {
    const { ai, providerId } = fakeAi(instance, t);
    const e = ai.layer.estimate([{ role: "chat", calls: 10, inputTokens: 1000, outputTokens: 500 }]);
    expect(e).toMatchObject({ mid: 0.015, low: 0.01125, high: 0.0225, currency: "USD", unknownPrices: [] });
    ai.catalogue.put(chatModel("fake:free", { prices: { input: null, output: 2 } }));
    ai.providers.bind({ role: "judge", providerId, modelId: "fake:free" }, null);
    expect(ai.layer.estimate([{ role: "judge", calls: 1, inputTokens: 1, outputTokens: 1 }])).toMatchObject({
      unknownPrices: ["judge"],
      mid: 0,
    });
    expect(ai.layer.estimate([{ role: "tts", calls: 1, inputTokens: 1, outputTokens: 1 }])).toMatchObject({
      notConfigured: ["tts"],
    });
  });

  it("estimates tokens conservatively and calibrates from reported usage", async () => {
    const { ai, fake } = fakeAi(instance, t);
    const long: Part[] = [{ kind: "user", text: "word ".repeat(10_000) }];
    const first = ai.layer.countTokens("chat", long);
    expect(first.exact).toBe(false);
    expect(first.tokens).toBeGreaterThan(50_000 / 3.5);
    // The provider reports 10,000 tokens for 50,000 characters: estimates move towards five a token.
    fake.script = [
      {
        events: [
          { type: "delta", text: "ok" },
          { type: "usage", usage: { inputTokens: 10_000, cachedTokens: 0, outputTokens: 1, exact: true } },
          { type: "end", finishReason: "stop", model: "chat-a" },
        ],
      },
    ];
    await collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts: long, maxOutputTokens: 5 }));
    const after = ai.layer.countTokens("chat", long);
    expect(after.tokens).toBeLessThan(first.tokens);
    expect(after.tokens).toBeGreaterThanOrEqual(Math.ceil((50_000 / 4.5) * 1.1));
  });

  it("records a thinking model's reasoning tokens on the call record (AI-24)", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [
      {
        events: [
          { type: "delta", text: "ok" },
          {
            type: "usage",
            usage: { inputTokens: 20, cachedTokens: 0, outputTokens: 300, reasoningTokens: 290, exact: true },
          },
          { type: "end", finishReason: "stop", model: "chat-a" },
        ],
      },
    ];
    await collect(ai.layer.stream({ role: "chat", purpose: "test" }, { parts, maxOutputTokens: 50 }));
    expect(ai.records.list({})[0]).toMatchObject({ outputTokens: 300, reasoningTokens: 290 });
  });
});

describe("provider test action (AI-28, acceptance 11)", { tags: ["unit"] }, () => {
  it("tests chat, extract and judge against a fake adapter, recording provider-test calls", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: "ready" }];
    expect(await ai.layer.test("chat", "admin")).toMatchObject({
      role: "chat",
      ok: true,
      model: "chat-a",
      error: null,
    });
    fake.script = [{ text: '{"ok": true}' }];
    expect(await ai.layer.test("extract", "admin")).toMatchObject({ ok: true, structuredOk: true });
    fake.script = [{ text: "nope" }];
    expect(await ai.layer.test("judge", "admin")).toMatchObject({
      ok: false,
      structuredOk: false,
      error: { code: "SchemaInvalid" },
    });
    expect(await ai.layer.test("tts", "admin")).toMatchObject({ ok: false, error: { code: "NotConfigured" } });
    // Chat, extract, and the judge's answer plus its repair; tts is refused before any call.
    expect(ai.records.list({ purpose: "provider-test" })).toHaveLength(4);
    // No book text, only the fixed test prompt.
    expect(fake.chatCalls.every((c) => c.parts.every((p) => p.text.length < 200))).toBe(true);
  });
});

describe("call records (AI-25)", { tags: ["unit"] }, () => {
  it("aggregates, exports CSV safely and prunes into daily totals", async () => {
    const { ai, fake } = fakeAi(instance, t);
    fake.script = [{ text: "ok" }];
    await collect(
      ai.layer.stream({ role: "chat", purpose: "conversation", payerUserId: "u1" }, { parts, maxOutputTokens: 5 }),
    );
    await collect(
      ai.layer.stream({ role: "chat", purpose: "=cmd()", payerUserId: "u2" }, { parts, maxOutputTokens: 5 }),
    );
    const byUser = ai.records.aggregate({}, "user");
    expect(byUser.map((r) => [r.key, r.calls])).toEqual([
      ["u1", 1],
      ["u2", 1],
    ]);
    const csv = ai.records.csv({});
    expect(csv.split("\r\n")[0]).toMatch(/^id,at,role,/);
    expect(csv).toContain(",'=cmd(),");
    const total = ai.records.aggregate({}, "role")[0]!;
    t.clock.set("2026-08-01T00:00:00Z");
    expect(ai.records.prune(90)).toBe(2);
    expect(ai.records.list({})).toHaveLength(0);
    expect(ai.records.aggregate({}, "role")[0]).toEqual(total);
    expect(ai.records.aggregate({}, "user").map((r) => r.key)).toEqual(["u1", "u2"]);
  });
});
