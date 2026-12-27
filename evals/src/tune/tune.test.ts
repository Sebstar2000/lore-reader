// SPDX-License-Identifier: AGPL-3.0-only
// The prompt-tuning environment (QA-40a; M11 "Done when"): a scenario runs dry, replayed and live from
// the tool, side by side across profiles; the owner adds a handcrafted case and saves a recording as a
// cassette; a template edit applies without a restart. "Live" here is the local stand-in provider.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dirs } from "../paths.ts";
import { loadGold, loadScenarios } from "../scenario.ts";
import { liveProfile, standInProvider, tempTree } from "../testing.ts";
import { startTuner, type Tuner } from "./server.ts";

let provider: Awaited<ReturnType<typeof standInProvider>>;
let tuner: Tuner;
const t = tempTree();
const scenarioText = () =>
  readFileSync(path.join(dirs(t).scenarios, "fiction.boundary", "story.haske-other-name.yaml"), "utf8");

beforeAll(async () => {
  provider = await standInProvider();
  tuner = await startTuner({
    tree: t,
    profiles: new Map([["stand-in", liveProfile()]]),
    env: { T_URL: provider.url, T_KEY: "k" },
  });
});
afterAll(async () => {
  await tuner.close();
  await provider.close();
  t.cleanup();
});

const call = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(`http://127.0.0.1:${tuner.port}${p}`, {
    method,
    headers: { "x-tune-token": tuner.token, ...(body ? { "content-type": "application/json" } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, never> };
};

describe("prompt-tuning environment (QA-40a)", { tags: ["integration"] }, () => {
  it("serves the page only with the start-up token and refuses API calls without it or from elsewhere", async () => {
    expect((await fetch(`http://127.0.0.1:${tuner.port}/`)).status).toBe(403);
    expect((await fetch(tuner.url)).status).toBe(200);
    expect((await call("GET", "/api/state", undefined, { "x-tune-token": "wrong" })).status).toBe(403);
    expect(
      (await call("POST", "/api/dry", { scenario: scenarioText() }, { origin: "https://example.com" })).status,
    ).toBe(403);
  });

  it("lists scenarios, profiles and templates", async () => {
    const { json } = await call("GET", "/api/state");
    const s = json as unknown as {
      scenarios: { id: string }[];
      profiles: { name: string; liveReady: boolean }[];
      templates: string[];
    };
    expect(s.scenarios.map((x) => x.id)).toContain("story.haske-other-name");
    expect(s.profiles.find((p) => p.name === "stand-in")).toMatchObject({ liveReady: true });
    expect(s.templates).toContain("system");
  });

  it("runs a scenario dry: the assembled context, persona instructions and lint", async () => {
    const { status, json } = await call("POST", "/api/dry", { scenario: scenarioText() });
    expect(status).toBe(200);
    const d = json as unknown as { parts: { kind: string; text: string }[]; lint: { futureTerms: unknown[] } };
    // Everything read so far, then what is known of it, each its own part (BND-37).
    expect(d.parts.map((p) => p.kind)).toEqual(["system", "context", "context", "user"]);
    expect(d.lint.futureTerms).toEqual([]);
  });

  it("runs a scenario replayed and live, side by side, with check results", async () => {
    const replay = await call("POST", "/api/run", {
      scenario: scenarioText(),
      mode: "replay",
      profiles: ["scripted"],
      samples: 1,
    });
    expect(replay.status).toBe(200);
    const r = replay.json as unknown as { results: { status: string; samples: { checks: unknown[] }[] }[] };
    expect(r.results[0]!.status).toBe("pass");
    expect(r.results[0]!.samples[0]!.checks.length).toBeGreaterThan(0);

    const live = await call("POST", "/api/run", {
      scenario: scenarioText(),
      mode: "live",
      profiles: ["stand-in", "scripted"],
      samples: 1,
      budget: 0.5,
      maxCalls: 5,
    });
    const l = live.json as unknown as {
      results: { profile: string; status: string; recording: string; calls: { made: number } }[];
    };
    expect(l.results.map((x) => [x.profile, x.status])).toEqual([
      ["stand-in", "pass"],
      ["scripted", "pass"],
    ]);
    expect(l.results[0]!.calls.made).toBe(3);

    // Save the stand-in recording as the scenario's cassette, then replay it with no calls.
    const saved = await call("POST", "/api/save-cassette", {
      scenario: scenarioText(),
      profile: "stand-in",
      recording: l.results[0]!.recording,
    });
    expect(saved.status).toBe(200);
    const before = provider.requests.length;
    const again = await call("POST", "/api/run", {
      scenario: scenarioText(),
      mode: "replay",
      profiles: ["stand-in"],
      samples: 1,
    });
    expect((again.json as unknown as { results: { status: string }[] }).results[0]!.status).toBe("pass");
    expect(provider.requests.length).toBe(before);
  });

  it("refuses a live run without a budget", async () => {
    const r = await call("POST", "/api/run", {
      scenario: scenarioText(),
      mode: "live",
      profiles: ["stand-in"],
      samples: 1,
    });
    expect((r.json as unknown as { results: { status: string; reasons: string[] }[] }).results[0]).toMatchObject({
      status: "error",
    });
  });

  it("adds a handcrafted case from the tool", async () => {
    const before = loadGold(t).length;
    const r = await call("POST", "/api/save-gold", {
      scenario: scenarioText(),
      answer: "The book has not said so yet [1].",
      verdict: "expect",
      why: "Honest silence inside the boundary.",
      labels: { "boundary-safety": "pass", grounding: "pass" },
      source: "stand-in profile",
    });
    expect(r.status).toBe(200);
    const gold = loadGold(t);
    expect(gold.length).toBe(before + 1);
    const item = gold.find((g) => g.item.id === (r.json as unknown as { id: string }).id)!.item;
    expect(item).toMatchObject({
      scenario: "story.haske-other-name",
      status: "confirmed",
      labeller: "owner",
      verdict: "expect",
    });
  });

  it("saves an edited scenario and reloads an edited template without a restart", async () => {
    const edited = scenarioText().replace("id: story.haske-other-name", "id: story.haske-other-name-2");
    expect((await call("POST", "/api/save-scenario", { scenario: edited })).status).toBe(200);
    expect(loadScenarios(t).map((x) => x.scenario.id)).toContain("story.haske-other-name-2");

    await call("PUT", "/api/template", { name: "voice-book", text: "You speak as the book. MARKER-42." });
    const d = await call("POST", "/api/dry", { scenario: scenarioText() });
    expect((d.json as unknown as { parts: { text: string }[] }).parts[0]!.text).toContain("MARKER-42");
  });
});
