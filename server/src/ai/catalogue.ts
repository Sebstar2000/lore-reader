// SPDX-License-Identifier: AGPL-3.0-only
// The model catalogue (AI-13, AI-14, AI-36, AI-38, AI-39). Stored in the database and edited through the
// admin API with no restart; the seed below arrives with releases and has an "as of" date. Lore never
// fetches prices or model lists from the project or any third party (P6).
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.ts";
import type { Clock } from "../determinism.ts";
import type { Role } from "./types.ts";

export type StructuredMode = "json-schema" | "json-mode" | "prompt";
export type TrainsOnInputs = "no" | "opt-out" | "yes" | "unknown";

/** Prices in the instance currency per million tokens; `null` is unknown, never zero (AI-21). */
export interface Prices {
  input: number | null;
  cachedInput?: number | null;
  cacheWrite?: number | null;
  output: number | null;
}

export interface ModelEntry {
  id: string;
  adapter: "openai-compatible" | "in-process";
  model: string;
  /** Model family, so the judge can be checked against chat (AI-40). */
  family: string | null;
  roles: Role[];
  contextWindow: number;
  maxOutput: number;
  structuredOutput: StructuredMode;
  promptCaching: "automatic" | "explicit" | "none";
  streaming: boolean;
  reasoning: string[] | null;
  /**
   * The effort sent when neither the binding nor the caller sets one. For models whose own default is
   * high: left alone, they think past the allowance and cut the answer short.
   */
  defaultEffort?: string;
  /** `wordpiece` counts exactly with the bundled tokenizer; `estimate` is calibrated from usage. */
  tokenizer: "wordpiece" | "estimate";
  prices: Prices;
  data: { trainsOnInputs: TrainsOnInputs; retention: string | null; checkedAt: string | null; notes?: string };
  allowsMinors: boolean | null;
  /** Local models only: the licence of the weights (AI-38). */
  weightsLicence: string | null;
  /** Eval status (AI-39): quality claims appear only for configurations that passed. */
  evalStatus: { suite: string; result: "pass" | "fail"; harnessVersion: string; date: string }[];
  /** Embedding models: the space they produce. */
  embedding?: {
    dimensions: number;
    normalisation: "l2";
    revision: string;
    maxInputTokens: number;
    queryPrefix?: string;
  };
  source: "seed" | "admin";
  asOf: string;
}

/** Binding a provider whose data notes say this needs an explicit acknowledgement (AI-36). */
export function needsDataAck(e: ModelEntry): boolean {
  // Stricter than AI-36's "yes or unknown": "opt-out" also needs it, because whether inputs are used
  // depends on the account tier the admin's key belongs to, which Lore cannot see.
  return e.data.trainsOnInputs !== "no";
}

export const seedAsOf = "2026-12-18";

/** A release's catalogue entry; `asOf` is given only where it was checked later than `seedAsOf`. */
type SeedEntry = Omit<ModelEntry, "source" | "asOf"> & { asOf?: string };

/**
 * The models suggested when an admin has not chosen one (D-AI-6). A suggestion only: nothing is bound,
 * sent or spent until the admin accepts the data notes and saves (AI-36). The judge has none, because it
 * should come from another family than chat (AI-40).
 */
export const suggestedModels: Partial<Record<Role, { adapter: ModelEntry["adapter"]; model: string }>> = {
  chat: { adapter: "openai-compatible", model: "deepseek/deepseek-v4.1-flash-1214" },
  extract: { adapter: "openai-compatible", model: "deepseek/deepseek-v4.1-flash-1214" },
};

/** When the Google entries' prices and data notes were checked. */
const googleCheckedAt = "2026-12-13";

/** The bundled embedding model's catalogue id. */
export const bundledEmbedModelId = "in-process:bge-small-en-v1.5";

/**
 * The seed catalogue. Hosted prices are in US dollars, from the provider's public price page on the
 * "as of" date (paid tier); admins correct them and set the instance currency. No quality claims: every
 * entry is "not evaluated" until it passes the eval suites (AI-39).
 */
export const seedCatalogue: SeedEntry[] = [
  {
    id: bundledEmbedModelId,
    adapter: "in-process",
    model: "bge-small-en-v1.5",
    family: "bge",
    roles: ["embed"],
    contextWindow: 512,
    maxOutput: 0,
    structuredOutput: "prompt",
    promptCaching: "none",
    streaming: false,
    reasoning: null,
    tokenizer: "wordpiece",
    prices: { input: 0, output: 0 },
    data: { trainsOnInputs: "no", retention: "none: runs inside Lore", checkedAt: googleCheckedAt },
    allowsMinors: true,
    weightsLicence: "MIT",
    evalStatus: [],
    embedding: {
      dimensions: 384,
      normalisation: "l2",
      revision: "ea104dacec62c0de699686887e3f920caeb4f3e3",
      maxInputTokens: 512,
      queryPrefix: "Represent this sentence for searching relevant passages: ",
    },
  },
  ...(["gemini-3.1-flash-lite", "gemini-2.5-flash-lite"] as const).map((model) => ({
    id: `openai-compatible:${model}`,
    adapter: "openai-compatible" as const,
    model,
    family: "gemini",
    roles: ["chat", "extract", "judge"] as Role[],
    contextWindow: 1_048_576,
    maxOutput: 65_536,
    structuredOutput: "json-schema" as const,
    promptCaching: "automatic" as const,
    streaming: true,
    reasoning: ["none", "low", "medium", "high"],
    tokenizer: "estimate" as const,
    prices:
      model === "gemini-3.1-flash-lite"
        ? { input: 0.25, cachedInput: 0.025, output: 1.5 }
        : { input: 0.1, cachedInput: 0.01, output: 0.4 },
    data: {
      trainsOnInputs: "opt-out" as const,
      retention: "see the provider's terms",
      checkedAt: googleCheckedAt,
      notes:
        "Google's price page says paid-tier content is not used to improve its products and free-tier content is. Use a paid-tier key for book text. OpenAI-compatible base URL: https://generativelanguage.googleapis.com/v1beta/openai",
    },
    allowsMinors: null,
    weightsLicence: null,
    evalStatus: [],
  })),
  ...openRouterSeed(),
];

/**
 * OpenRouter (https://openrouter.ai/api/v1), one key for many hosted models. Prices are OpenRouter's
 * default-route prices per million tokens on the "as of" date, except where noted; a request can be routed to any of a model's
 * providers, so the data notes are "unknown" and binding one needs the acknowledgement (AI-36).
 * Structured output and reasoning are declared only where OpenRouter's model list says the model
 * supports them (DeepSeek Flash is noted below); the rest use prompt-only JSON until an admin edits the entry.
 */
function openRouterSeed(): SeedEntry[] {
  const entry = (
    model: string,
    family: string,
    prices: Prices,
    more: Partial<
      Pick<
        SeedEntry,
        "contextWindow" | "maxOutput" | "structuredOutput" | "reasoning" | "defaultEffort" | "promptCaching" | "asOf"
      >
    > = {},
  ): SeedEntry => ({
    id: `openrouter:${model}`,
    adapter: "openai-compatible",
    model,
    family,
    roles: ["chat", "extract", "judge"],
    contextWindow: more.contextWindow ?? 1_000_000,
    maxOutput: more.maxOutput ?? 32_768,
    structuredOutput: more.structuredOutput ?? "prompt",
    promptCaching: more.promptCaching ?? "none",
    streaming: true,
    reasoning: more.reasoning ?? null,
    ...(more.defaultEffort !== undefined ? { defaultEffort: more.defaultEffort } : {}),
    tokenizer: "estimate",
    prices,
    data: {
      trainsOnInputs: "unknown",
      retention: "depends on the provider OpenRouter routes to",
      checkedAt: more.asOf ?? seedAsOf,
      notes:
        "Through OpenRouter: base URL https://openrouter.ai/api/v1. In OpenRouter's privacy settings, turn off providers that may train on inputs before sending book text.",
    },
    allowsMinors: null,
    weightsLicence: null,
    evalStatus: [],
    ...(more.asOf !== undefined ? { asOf: more.asOf } : {}),
  });
  const flashPrices: Prices = { input: 0.15, output: 0.6 };
  return [
    // The model the 2026-12-18 checkpoint's live check used.
    entry(
      "google/gemini-4-hydrogen",
      "gemini",
      { input: 1.5, cachedInput: 0.075, output: 7.5 },
      {
        contextWindow: 1_048_576,
        maxOutput: 65_536,
        structuredOutput: "json-schema",
        reasoning: ["none", "low", "medium", "high"],
        promptCaching: "automatic",
      },
    ),
    entry("anthropic/claude-haiku-5.5", "claude", { input: 0.1, output: 0.5 }),
    entry("anthropic/claude-sonnet-5.5", "claude", { input: 2, output: 10 }),
    entry("openai/gpt-6-luna", "gpt", { input: 0.1, output: 0.5 }, { contextWindow: 1_050_000 }),
    // A thinking model: OpenRouter's model list gives it `reasoning`, and it thinks unless told not to.
    // Without the declaration the layer added no thinking allowance, and a 4000-token extraction cap
    // went entirely on thinking (the first live ingestion). Its own default effort is high, and
    // even at low, live extraction calls (2026-12-24) thought for 3,200 to 6,900 tokens and were cut short, so
    // thinking is off unless a binding turns it on. It uses JSON mode with the schema in the prompt,
    // although OpenRouter lists enforced schemas: enforced, live calls often came back with every list empty
    // or ran past the limit, and with neither a long answer came back as invalid JSON. A whole book was
    // ingested on these settings.
    //
    // The prices are deliberately above the headline ones ($0.02 and $0.10 for the December version):
    // dozens of hosts serve it, OpenRouter picks one per request, and spending caps are counted from these
    // numbers. Most hosts charge this or less, so a cap errs towards stopping early.
    entry("deepseek/deepseek-v4.1-flash-1214", "deepseek", flashPrices, {
      contextWindow: 1_048_576,
      structuredOutput: "json-mode",
      reasoning: ["none", "low", "high"],
      defaultEffort: "none",
      asOf: "2026-12-24",
    }),
    entry("deepseek/deepseek-v4.1-flash", "deepseek", flashPrices, {
      reasoning: ["none", "low", "high"],
      defaultEffort: "none",
      asOf: "2026-12-24",
    }),
  ];
}

interface Row {
  id: string;
  adapter: string;
  model: string;
  family: string | null;
  entry: string;
  source: "seed" | "admin";
  as_of: string;
}

function fromRow(r: Row): ModelEntry {
  return { ...(JSON.parse(r.entry) as ModelEntry), id: r.id, source: r.source, asOf: r.as_of };
}

export class Catalogue {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;

  constructor(db: DatabaseSync, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  /**
   * Insert seed entries the database does not have yet, and bring entries still as seeded up to the
   * current seed, so a corrected capability reaches existing instances. Admin edits are never
   * overwritten (AI-13), and a seed entry whose model an admin already added under another id is
   * skipped: names are unique per adapter and model, and the admin's row wins.
   */
  seed(): void {
    const now = this.clock.now().toISOString();
    transaction(this.db, () => {
      const taken = this.db.prepare(`SELECT 1 FROM ai_models WHERE adapter = ? AND model = ? AND id <> ?`);
      const ins = this.db.prepare(
        `INSERT INTO ai_models (id, adapter, model, family, entry, source, as_of, updated_at)
         VALUES (?, ?, ?, ?, ?, 'seed', ?, ?)
         ON CONFLICT (id) DO UPDATE SET adapter = excluded.adapter, model = excluded.model,
           family = excluded.family, entry = excluded.entry, as_of = excluded.as_of, updated_at = excluded.updated_at
         WHERE ai_models.source = 'seed' AND ai_models.entry IS NOT excluded.entry`,
      );
      for (const e of seedCatalogue) {
        if (taken.get(e.adapter, e.model, e.id)) continue;
        ins.run(e.id, e.adapter, e.model, e.family, JSON.stringify(e), e.asOf ?? seedAsOf, now);
      }
    });
  }

  list(): ModelEntry[] {
    return (this.db.prepare(`SELECT * FROM ai_models ORDER BY adapter, model`).all() as unknown as Row[]).map(fromRow);
  }

  get(id: string): ModelEntry | undefined {
    const r = this.db.prepare(`SELECT * FROM ai_models WHERE id = ?`).get(id) as Row | undefined;
    return r ? fromRow(r) : undefined;
  }

  /** The suggested model for a role, under whatever id this instance lists it. */
  suggested(role: Role): ModelEntry | undefined {
    const s = suggestedModels[role];
    return s && this.list().find((m) => m.adapter === s.adapter && m.model === s.model && m.roles.includes(role));
  }

  /** Create or replace an entry; an edited seed entry becomes the admin's (AI-13). */
  put(e: Omit<ModelEntry, "source" | "asOf"> & { asOf?: string }): ModelEntry {
    const now = this.clock.now().toISOString();
    const { asOf: given, ...rest } = e;
    const asOf = given ?? now.slice(0, 10);
    this.db
      .prepare(
        `INSERT INTO ai_models (id, adapter, model, family, entry, source, as_of, updated_at)
         VALUES (?, ?, ?, ?, ?, 'admin', ?, ?)
         ON CONFLICT (id) DO UPDATE SET adapter = excluded.adapter, model = excluded.model, family = excluded.family,
           entry = excluded.entry, source = 'admin', as_of = excluded.as_of, updated_at = excluded.updated_at`,
      )
      .run(e.id, e.adapter, e.model, e.family, JSON.stringify(rest), asOf, now);
    return this.get(e.id)!;
  }
}
