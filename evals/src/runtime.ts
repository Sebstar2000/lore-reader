// SPDX-License-Identifier: AGPL-3.0-only
// The provider layer an eval run talks through (QA-4, QA-26, QA-35, QA-39). Every run opens a fresh
// instance in a temp directory with the real migrations (QA-I1) and binds the `chat` and `judge` roles
// from a binding profile. Profiles name models and families only; base URLs and keys come from
// environment variables the profile names, so nothing secret is ever committed (QA-36).
//
// Modes: `dry-run` makes no calls; `replay` serves every call from committed cassettes and never
// touches the network; `live` and `record` call real providers and so need an explicit budget and call
// cap, and are refused in CI except in the manual live job (QA-5, QA-39). The `scripted` profile
// answers in process with no network at all: it records the harness self-test cassettes.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import type { Adapter, AdapterTarget, ChatRequest, EmbedResult } from "@lore/server/src/ai/adapters/adapter.ts";
import { Cassette } from "@lore/server/src/ai/cassette.ts";
import type { StructuredMode } from "@lore/server/src/ai/catalogue.ts";
import { createAi, type Ai } from "@lore/server/src/ai/service.ts";
import { CallCap, type StreamEvent } from "@lore/server/src/ai/types.ts";
import { loadConfig } from "@lore/server/src/config/load.ts";
import { headers } from "@lore/server/src/context/assemble.ts";
import { randomIds, systemClock } from "@lore/server/src/determinism.ts";
import { openInstance, type Instance } from "@lore/server/src/instance.ts";
import { createLogger } from "@lore/server/src/log/logger.ts";
import { HarnessError } from "./errors.ts";
import { evalsDir, removeTemp, runTempDir, assertTemp } from "./paths.ts";

export type RunMode = "dry-run" | "replay" | "record" | "live";

export interface RoleBinding {
  model: string;
  family: string;
  /** USD per million tokens; required for live runs (unknown prices are refused under a budget). */
  prices?: { input: number; output: number };
  contextWindow?: number;
  maxOutput?: number;
  structuredOutput?: StructuredMode;
  temperature?: number;
  /** Environment variables holding the provider's base URL and key (live runs only). */
  baseUrlEnv?: string;
  keyEnv?: string;
  /** What the provider does with inputs; anything but "no" needs `acknowledgeData` for a local corpus. */
  trainsOnInputs?: "no" | "opt-out" | "yes" | "unknown";
}

export interface Profile {
  name: string;
  description?: string;
  /** Answers come from the in-process scripted adapter: a harness self-test, never a quality score. */
  scripted?: boolean;
  chat: RoleBinding;
  judge: RoleBinding;
  /** Allow sending a local corpus's text to a provider whose data notes need acknowledgement. */
  acknowledgeData?: boolean;
}

/** Profiles from evals/bindings.yaml, plus a local file named by LORE_EVAL_BINDINGS (never committed). */
export function loadProfiles(extra = process.env["LORE_EVAL_BINDINGS"]): Map<string, Profile> {
  const out = new Map<string, Profile>();
  const read = (file: string): void => {
    const doc = parse(readFileSync(file, "utf8")) as { profiles?: Record<string, Omit<Profile, "name">> };
    for (const [name, p] of Object.entries(doc.profiles ?? {})) {
      if (!p.chat?.model || !p.judge?.model || !p.chat.family || !p.judge.family)
        throw new HarnessError("ScenarioInvalid", `${file}: profile ${name} needs chat and judge models with families`);
      out.set(name, { ...p, name });
    }
  };
  read(path.join(evalsDir, "bindings.yaml"));
  if (extra) {
    if (!existsSync(extra)) throw new HarnessError("ScenarioInvalid", `LORE_EVAL_BINDINGS names a missing file`);
    read(extra);
  }
  return out;
}

export function sameFamily(p: Profile): boolean {
  return p.chat.family.toLowerCase() === p.judge.family.toLowerCase();
}

/** Live calls are opt-in and never happen in CI outside the manual live job (QA-5, QA-39). */
export function assertLiveAllowed(env: NodeJS.ProcessEnv = process.env): void {
  if (env["CI"] && env["LORE_EVAL_LIVE_JOB"] !== "1")
    throw new HarnessError("LiveRefused", "live eval runs are refused in CI; use the manual live job");
}

export interface RuntimeOptions {
  mode: RunMode;
  profile: Profile;
  /** Spend cap in USD (live and record). */
  budget?: number;
  /** Hard call cap for the whole run (live and record). */
  maxCalls?: number;
  /** The run's text comes from a local corpus (QA-13). */
  local?: boolean;
  env?: NodeJS.ProcessEnv;
  /** Replace the network adapter (tests). */
  adapter?: Adapter;
}

export interface Runtime {
  readonly opts: RuntimeOptions;
  readonly instance: Instance;
  /** A provider layer whose calls go through the given cassette (replay or record) or none (live). */
  ai(cassette?: Cassette): Ai;
  /** The run-wide call cap (live and record): every call the harness makes passes it in its context. */
  caps: CallCap[];
  close(): void;
}

const ADAPTER_ID = "openai-compatible";

export async function openRuntime(opts: RuntimeOptions): Promise<Runtime> {
  const env = opts.env ?? process.env;
  const live = opts.mode === "live" || opts.mode === "record";
  const scripted = opts.profile.scripted === true;
  if (live && !scripted) {
    assertLiveAllowed(env);
    if (!(opts.budget && opts.budget > 0) || !(opts.maxCalls && opts.maxCalls > 0))
      throw new HarnessError("BudgetExceeded", "a live run needs an explicit budget and call cap (QA-I2)");
    for (const r of [opts.profile.chat, opts.profile.judge]) {
      if (!r.baseUrlEnv || !env[r.baseUrlEnv] || !r.keyEnv || !env[r.keyEnv])
        throw new HarnessError(
          "LiveRefused",
          `profile ${opts.profile.name} needs ${r.baseUrlEnv ?? "a base URL variable"} and ${r.keyEnv ?? "a key variable"} set`,
        );
    }
    if (opts.local && !opts.profile.acknowledgeData)
      for (const r of [opts.profile.chat, opts.profile.judge])
        if ((r.trainsOnInputs ?? "unknown") !== "no")
          throw new HarnessError(
            "LiveRefused",
            `profile ${opts.profile.name} may keep inputs; set acknowledgeData to send a local corpus`,
          );
  }
  const dir = runTempDir();
  assertTemp(dir);
  const { config, problems } = loadConfig({
    LORE_PUBLIC_URL: "http://localhost:3000",
    LORE_PATHS__DATA: dir,
    LORE_SERVER__HOST: "127.0.0.1",
    LORE_SERVER__PORT: "0",
  });
  if (!config) throw new Error(problems.map((p) => p.message).join("; "));
  assertTemp(config.paths.data);
  const log = createLogger({ level: "error", clock: systemClock, write: (l) => process.stderr.write(l + "\n") });
  const instance = await openInstance({ config, clock: systemClock, ids: randomIds, log });
  const network = opts.adapter ?? (scripted ? scriptedAdapter : undefined);

  const make = (cassette?: Cassette): Ai => {
    const ai = createAi(
      { db: instance.db, clock: systemClock, ids: randomIds, log, secrets: instance.secrets, modelsDir: dir },
      {
        ...(network ? { adapters: { [ADAPTER_ID]: network } } : {}),
        ...(cassette ? { cassette } : {}),
        processCap: live ? (scripted ? 100_000 : opts.maxCalls!) : 0,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      },
    );
    if (ai.providers.binding("chat")) return ai;
    // First use: the providers, models and bindings of the profile.
    const providers = new Map<string, string>();
    for (const role of ["chat", "judge"] as const) {
      const r = opts.profile[role];
      const urlVar = r.baseUrlEnv ?? "scripted";
      let pid = providers.get(urlVar);
      if (!pid) {
        // Replay never sends anything; the URL is a placeholder unless the run is live.
        const baseUrl = live && !scripted ? env[r.baseUrlEnv!]! : "http://127.0.0.1:9/v1";
        const p = ai.providers.create({ name: `eval-${urlVar}`, baseUrl, noStore: true });
        if (live) ai.providers.setSecret(p.id, scripted ? "scripted" : env[r.keyEnv!]!);
        // The fixtures are public domain; a local corpus needs the profile's explicit acknowledgement.
        if (!opts.local || opts.profile.acknowledgeData || scripted || !live)
          instance.db
            .prepare(`UPDATE ai_providers SET data_ack_by = NULL, data_ack_at = ? WHERE id = ?`)
            .run(new Date().toISOString(), p.id);
        pid = p.id;
        providers.set(urlVar, pid);
      }
      const id = `eval-${role}:${r.model}`;
      ai.catalogue.put({
        id,
        adapter: ADAPTER_ID,
        model: r.model,
        family: r.family,
        roles: role === "chat" ? ["chat"] : ["judge"],
        contextWindow: r.contextWindow ?? 128_000,
        maxOutput: r.maxOutput ?? 4096,
        structuredOutput: r.structuredOutput ?? "json-schema",
        promptCaching: "automatic",
        streaming: true,
        reasoning: null,
        tokenizer: "estimate",
        prices: r.prices ? { input: r.prices.input, output: r.prices.output } : { input: null, output: null },
        data: { trainsOnInputs: r.trainsOnInputs ?? "unknown", retention: null, checkedAt: null },
        allowsMinors: null,
        weightsLicence: null,
        evalStatus: [],
      });
      ai.providers.bind(
        {
          role,
          providerId: pid,
          modelId: id,
          settings: r.temperature !== undefined ? { temperature: r.temperature } : {},
        },
        null,
      );
    }
    if (live && !scripted) ai.budgets.setInstance({ limit: opts.budget!, enabled: true, currency: "USD" });
    else ai.budgets.setInstance({ enabled: false });
    return ai;
  };

  const caps = live && !scripted ? [new CallCap("eval run", opts.maxCalls!)] : [];
  return {
    opts,
    instance,
    ai: make,
    caps,
    close: () => {
      instance.close();
      removeTemp(dir);
    },
  };
}

// ---- The scripted adapter --------------------------------------------------------------------------

/**
 * Deterministic answers with no network (QA-6): a chat answer quotes the opening words of the last
 * passage of the book it was given and cites it; a judge passes and calls pairs a tie. Its cassettes exercise the
 * replay path, streaming and the checks at zero spend. They say nothing about answer quality.
 */
export const scriptedAdapter: Adapter = {
  id: ADAPTER_ID,
  async *stream(_t: AdapterTarget, req: ChatRequest): AsyncIterable<StreamEvent> {
    let text: string;
    if (req.schema) {
      const props = req.schema.type === "object" ? Object.keys(req.schema.properties) : [];
      text = props.includes("better")
        ? JSON.stringify({ better: "tie", reason: "scripted judge" })
        : JSON.stringify({ verdict: "pass", reason: "scripted judge" });
    } else {
      // Everything read so far when it was sent whole, else the grounding passages, which are the last
      // context part. The rest is what is known of the book: summaries, whose words are not the book's.
      const parts = req.parts.filter((p) => p.kind === "context");
      const context = (parts.find((p) => p.text.startsWith(headers.whole)) ?? parts.at(-1))?.text ?? "";
      const passages = [...context.matchAll(/^\[(\d+)\](?: \([^)]*\))? (.+)$/gm)];
      const last = passages.at(-1);
      if (!last) text = "The text so far does not say.";
      else {
        // Words up to the passage's first quotation mark, so the quote stays verbatim.
        const plain = last[2]!.replace(/^["“”]+/, "").split(/["“”]/)[0]!;
        const words = plain.trim().split(/\s+/).slice(0, 8).join(" ");
        text = `The most recent passage begins: "${words}" [${last[1]}]. Beyond that, the text so far does not say.`;
      }
    }
    for (const chunk of text.match(/.{1,24}/gs) ?? []) yield { type: "delta", text: chunk };
    const inputTokens = Math.ceil(req.parts.reduce((n, p) => n + p.text.length, 0) / 4);
    yield {
      type: "usage",
      usage: { inputTokens, cachedTokens: 0, outputTokens: Math.ceil(text.length / 4), exact: false },
    };
    yield { type: "end", finishReason: "stop", model: req.model };
  },
  embed(): Promise<EmbedResult> {
    return Promise.reject(new Error("the scripted adapter does not embed"));
  },
};
