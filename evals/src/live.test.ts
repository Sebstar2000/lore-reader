// SPDX-License-Identifier: AGPL-3.0-only
// The live path end to end against a local stand-in for an OpenAI-compatible provider on 127.0.0.1:
// the real adapter, keys from the environment, the budget, a recording that then replays with no
// calls. No real provider is ever contacted by any test (QA-5).
import { existsSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { run, cassetteFile } from "./run.ts";
import { liveProfile, standInProvider, tempTree } from "./testing.ts";
import { loadScenarios } from "./scenario.ts";

let provider: Awaited<ReturnType<typeof standInProvider>>;
beforeAll(async () => {
  provider = await standInProvider();
});
afterAll(() => provider.close());
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

describe("live and record modes", { tags: ["integration"] }, () => {
  it("records a live run and replays the recording with zero calls", async () => {
    const t = tempTree();
    cleanups.push(t.cleanup);
    const env = { T_URL: provider.url, T_KEY: "test-key" };
    const filter = { scenario: "story.haske-other-name" };
    const live = await run({
      tree: t,
      mode: "record",
      profile: liveProfile(),
      env,
      budget: 1,
      maxCalls: 20,
      filter,
      samples: 2,
      write: false,
    });
    expect(live.scenarios[0]).toMatchObject({ status: "pass" });
    expect(live.calls.made).toBe(6); // two answers, two judged dimensions each
    expect(live.calls.cost).toBeGreaterThan(0);
    expect(live.sameFamily).toBe(false);
    expect(live.labels).toEqual([]);
    const sent = provider.requests as { auth: string; body: { model: string } }[];
    expect(sent.every((r) => r.auth === "Bearer test-key")).toBe(true);
    expect(new Set(sent.map((r) => r.body.model))).toEqual(new Set(["chat-x", "judge-y"]));

    const s = loadScenarios(t).find((x) => x.scenario.id === filter.scenario)!.scenario;
    expect(existsSync(cassetteFile(t, s, "stand-in"))).toBe(true);
    const before = provider.requests.length;
    const replay = await run({ tree: t, mode: "replay", profile: liveProfile(), filter, samples: 2, write: false });
    expect(replay.scenarios[0]).toMatchObject({ status: "pass" });
    expect(replay.calls).toMatchObject({ made: 0, replayed: 6, cost: 0 });
    expect(provider.requests.length).toBe(before);
  });

  it("refuses a call the budget cannot cover before sending it", async () => {
    const t = tempTree();
    cleanups.push(t.cleanup);
    const env = { T_URL: provider.url, T_KEY: "k" };
    const before = provider.requests.length;
    const err = await run({
      tree: t,
      mode: "live",
      profile: liveProfile({ chat: { ...liveProfile().chat, prices: { input: 1_000_000, output: 1_000_000 } } }),
      env,
      budget: 0.01,
      maxCalls: 10,
      filter: { scenario: "story.haske-other-name" },
      samples: 1,
      write: false,
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "BudgetExceeded" });
    expect(provider.requests.length).toBe(before);
  });
});
