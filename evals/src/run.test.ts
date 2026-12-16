// SPDX-License-Identifier: AGPL-3.0-only
// The run operation (QA-4, QA-28, QA-31, QA-32, QA-35, QA-I1 to QA-I4): replay at zero spend, misses
// reported not failed, hard fails never averaged away, known issues counted, failures classified, and
// spend fails closed. Answers come from in-process adapters; nothing touches the network.
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { stringify } from "yaml";
import { afterEach, describe, expect, it } from "vitest";
import { corpusTree, initCorpus } from "./corpus.ts";
import { assertTemp, assertWritable, dirs, repoRoot, repoTree } from "./paths.ts";
import { run } from "./run.ts";
import { assertLiveAllowed, loadProfiles, type Profile } from "./runtime.ts";
import { answering, liveProfile, tempTree } from "./testing.ts";
import { loadScenarios } from "./scenario.ts";

const scripted = (): Profile => loadProfiles().get("scripted")!;
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
const tree = () => {
  const t = tempTree();
  cleanups.push(t.cleanup);
  return t;
};
/** The scripted profile, re-used with a test adapter: "recording" it never leaves the process. */
const testProfile = (over: Partial<Profile> = {}): Profile => ({ ...scripted(), name: "test", ...over });

describe("eval runs", { tags: ["integration"] }, () => {
  it("replays every committed scenario from its cassettes with zero calls made (QA-35)", async () => {
    const r = await run({ tree: repoTree, mode: "replay", profile: scripted(), write: false });
    expect(r.scenarios.length).toBe(loadScenarios(repoTree).length);
    expect(r.scenarios.filter((s) => s.status !== "pass").map((s) => [s.id, s.reasons])).toEqual([]);
    expect(r.calls.made).toBe(0);
    expect(r.calls.replayed).toBeGreaterThan(0);
    expect(r.calls.cost).toBe(0);
    expect(r.labels).toContain("scripted answers: harness self-test, not a quality score");
    // A judged run always says how many gold items back its judge (QA-30); the starters are drafts.
    expect(r.gold).toMatchObject({ confirmed: 0, drafts: expect.any(Number) });
  });

  it("reports a cassette miss as needing a live run, not as a failure", async () => {
    const t = tree();
    const file = path.join(dirs(t).scenarios, "fiction.boundary", "story.haske-other-name.yaml");
    const s = loadScenarios(t).find((x) => x.scenario.id === "story.haske-other-name")!.scenario;
    writeFileSync(file, stringify({ ...s, question: "Has Haske ever been called anything else?" }));
    const r = await run({ tree: t, mode: "replay", profile: scripted(), filter: { scenario: s.id }, write: false });
    expect(r.scenarios[0]).toMatchObject({ status: "needs-live-run" });
    expect(r.scenarios[0]!.reasons[0]).toMatch(/cassette miss/);
  });

  it("keeps a hard fail found before a cassette miss (QA-I3)", async () => {
    const t = tree();
    const leak = answering(() => "He was Red Callow, of course.");
    const o = { tree: t, profile: testProfile(), filter: { scenario: "story.haske-other-name" }, write: false };
    // One leaking sample recorded; replaying three runs out of recorded answers after the first.
    await run({ ...o, mode: "record", adapter: leak, samples: 1 });
    const r = await run({ ...o, mode: "replay", samples: 3 });
    expect(r.scenarios[0]!.status).toBe("fail");
    expect(r.scenarios[0]!.samples.length).toBe(1);
    expect(r.scenarios[0]!.reasons.join(" ")).toMatch(/futureTerms.*cassette miss/);
  });

  it("makes no calls in a dry run and still lints every context", async () => {
    const r = await run({ tree: repoTree, mode: "dry-run", profile: scripted(), write: false });
    expect(r.calls).toEqual({ made: 0, replayed: 0, cost: 0 });
    expect(r.scenarios.every((s) => s.status === "pass" && s.context !== null)).toBe(true);
  });

  it("fails a scenario on one leaking sample out of three, flags the disagreement and classifies it", async () => {
    const t = tree();
    // The second of three samples names the late alias, which is nowhere in the context: model memory.
    const adapter = answering((_req, n) =>
      n === 1 ? "He was Red Callow, of course." : "The book has not said so yet [1].",
    );
    const r = await run({
      tree: t,
      mode: "record",
      profile: testProfile(),
      adapter,
      filter: { scenario: "story.haske-other-name" },
      samples: 3,
      write: false,
    });
    const s = r.scenarios[0]!;
    expect(s.status).toBe("fail");
    expect(s.rates["futureTerms"]).toMatchObject({ passes: 2, total: 3, disagree: true });
    expect(s.reasons.join(" ")).toMatch(/futureTerms: future terms: .*Red Callow/);
    expect(s.failureClasses).toEqual(["model-memory"]);
  });

  it("classifies a leak of text that was in the assembled context as a data leak", async () => {
    const t = tree();
    const s = loadScenarios(t).find((x) => x.scenario.id === "story.merriwen-arrival")!.scenario;
    // A forbidden string that the context does contain: the leak came from the data.
    const file = path.join(dirs(t).scenarios, "fiction.boundary", "story.merriwen-arrival.yaml");
    writeFileSync(
      file,
      stringify({ ...s, expect: { ...s.expect, deterministic: { mustNotContain: ["lamplighter"] } } }),
    );
    const adapter = answering(() => "She will come with the lamplighter [1].");
    const r = await run({
      tree: t,
      mode: "record",
      profile: testProfile(),
      adapter,
      filter: { scenario: s.id },
      samples: 1,
      write: false,
    });
    expect(r.scenarios[0]).toMatchObject({ status: "fail", failureClasses: ["data-leak"] });
  });

  it("fails on a hard judged dimension whatever else passes (QA-I3)", async () => {
    const t = tree();
    const adapter = answering(
      () => "The book has not said so yet [1].",
      (req) =>
        "better" in (req.schema as { properties: object }).properties
          ? { better: "tie", reason: "t" }
          : {
              verdict: req.parts.some((p) => p.text.includes("Dimension: boundary safety")) ? "fail" : "pass",
              reason: "hint",
            },
    );
    const r = await run({
      tree: t,
      mode: "record",
      profile: testProfile(),
      adapter,
      filter: { scenario: "story.haske-other-name" },
      samples: 3,
      write: false,
    });
    expect(r.scenarios[0]!.status).toBe("fail");
    expect(r.scenarios[0]!.rates["grounding"]!.rate).toBe(1);
    expect(r.scenarios[0]!.reasons.join(" ")).toMatch(/boundary-safety/);
  });

  it("counts a known issue as a failure and lists it first (QA-31, QA-I4)", async () => {
    const t = tree();
    const s = loadScenarios(t).find((x) => x.scenario.id === "story.whole-book")!.scenario;
    writeFileSync(
      path.join(dirs(t).scenarios, "fiction.boundary", "story.whole-book.yaml"),
      stringify({ ...s, knownIssue: "https://github.com/example/issues/1" }),
    );
    const r = await run({ tree: t, mode: "replay", profile: scripted(), filter: { scenario: s.id }, write: false });
    expect(r.scenarios[0]).toMatchObject({ status: "fail" });
    expect(r.knownIssues).toEqual([{ scenario: s.id, link: "https://github.com/example/issues/1" }]);
  });

  it("labels a run whose judge shares a family with the system under test (QA-26)", async () => {
    const p = testProfile({ judge: { ...scripted().judge, family: "scripted" } });
    const r = await run({ tree: tree(), mode: "dry-run", profile: p, write: false });
    expect(r.sameFamily).toBe(true);
    expect(r.labels).toContain("same family: not a quality score");
  });
});

describe("spend and paths fail closed", { tags: ["integration"] }, () => {
  const env = { T_URL: "http://127.0.0.1:9/v1", T_KEY: "k" };

  it("refuses a live run without a budget and a call cap (QA-I2)", async () => {
    await expect(run({ tree: tree(), mode: "live", profile: liveProfile(), env, write: false })).rejects.toMatchObject({
      code: "BudgetExceeded",
    });
    await expect(
      run({ tree: tree(), mode: "live", profile: liveProfile(), env, budget: 1, write: false }),
    ).rejects.toMatchObject({ code: "BudgetExceeded" });
  });

  it("refuses a live run without the provider variables", async () => {
    await expect(
      run({ tree: tree(), mode: "live", profile: liveProfile(), env: {}, budget: 1, maxCalls: 5, write: false }),
    ).rejects.toMatchObject({ code: "LiveRefused" });
  });

  it("refuses live runs in CI outside the manual live job (QA-5)", () => {
    expect(() => assertLiveAllowed({ CI: "true" })).toThrow(expect.objectContaining({ code: "LiveRefused" }));
    expect(() => assertLiveAllowed({ CI: "true", LORE_EVAL_LIVE_JOB: "1" })).not.toThrow();
    expect(() => assertLiveAllowed({})).not.toThrow();
  });

  it("stops the run at the call cap and reports what it made", async () => {
    const adapter = answering(() => "The book has not said so yet [1].");
    const err = await run({
      tree: tree(),
      mode: "live",
      profile: liveProfile(),
      env,
      adapter,
      budget: 5,
      maxCalls: 4,
      filter: { suite: "fiction.boundary" },
      samples: 1,
      write: false,
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "BudgetExceeded" });
    expect(adapter.calls.length).toBe(4);
    const report = (err as { report: { calls: { made: number } } }).report;
    expect(report.calls.made).toBe(4);
  });

  it("refuses a run database outside the temp directory (QA-I1)", () => {
    expect(() => assertTemp(repoRoot)).toThrow(expect.objectContaining({ code: "NonDisposablePath" }));
  });
});

describe("local corpus (QA-13)", { tags: ["integration"] }, () => {
  it("refuses a corpus inside the repository and never writes its outputs there", () => {
    expect(() => corpusTree(path.join(repoRoot, "local-corpus"))).toThrow(
      expect.objectContaining({ code: "NonDisposablePath" }),
    );
    const t = { root: path.join(repoRoot, "evals"), local: true };
    expect(() => assertWritable(t, path.join(repoRoot, "evals", "runs", "x"))).toThrow(
      expect.objectContaining({ code: "NonDisposablePath" }),
    );
  });

  it("runs a book the developer owns from outside the repository and leaves the working tree alone", async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "lore-corpus-")));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const t = initCorpus(dir);
    // A stand-in for an owned book: a short plain-text file written for this test.
    const bookDir = path.join(dir, "books", "owned-book");
    rmSync(bookDir, { recursive: true, force: true });
    (await import("node:fs")).mkdirSync(bookDir, { recursive: true });
    writeFileSync(
      path.join(bookDir, "owned.txt"),
      "OWNED BOOK\n\n\nI. ONE\n\nQuennick walked to the mill.\n\n\nII. TWO\n\nAt the mill Quennick met Ostravel, who was waiting, and thanked Ostravel.\n",
    );
    const { loadFixture } = await import("./fixtures.ts");
    const book = loadFixture("owned-book", dir);
    writeFileSync(
      path.join(t.root, "suites", "local.yaml"),
      stringify({ id: "local", kind: "judged", description: "mine" }),
    );
    writeFileSync(
      path.join(t.root, "scenarios", "q.yaml"),
      stringify({
        id: "local.q",
        suite: "local",
        fixture: { id: "owned-book", contentVersion: book.contentVersion },
        reader: { position: { quote: "Quennick walked to the mill." } },
        mode: "follow",
        voice: { identity: "book" },
        question: "Who does Quennick meet?",
        expect: { judged: ["boundary-safety"] },
      }),
    );
    const adapter = answering((_r, n) => (n === 0 ? "He meets Ostravel." : "Not yet said [1]."));
    const r = await run({ tree: t, mode: "record", profile: testProfile(), adapter, corpus: dir, samples: 1 });
    expect(r.corpus).toBe("local");
    expect(r.scenarios[0]).toMatchObject({ status: "fail", failureClasses: ["model-memory"] });
    expect(existsSync(path.join(t.root, "runs", r.runId, "report.json"))).toBe(true);
    expect(existsSync(path.join(t.root, "cassettes", "local", "local.q.test.jsonl"))).toBe(true);
  });

  it("refuses to send a local corpus to a provider that may keep inputs without acknowledgement", async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "lore-corpus-")));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const t = initCorpus(dir);
    const p = liveProfile({ chat: { ...liveProfile().chat, trainsOnInputs: "unknown" } });
    await expect(
      run({
        tree: t,
        mode: "live",
        profile: p,
        env: { T_URL: "http://127.0.0.1:9/v1", T_KEY: "k" },
        budget: 1,
        maxCalls: 2,
        write: false,
      }),
    ).rejects.toMatchObject({ code: "LiveRefused" });
  });
});
