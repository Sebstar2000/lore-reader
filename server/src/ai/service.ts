// SPDX-License-Identifier: AGPL-3.0-only
// Wires the provider layer together for the server, scripts and evals.
import type { DatabaseSync } from "node:sqlite";
import type { Clock, Ids } from "../determinism.ts";
import type { Logger } from "../log/logger.ts";
import type { SecretStore } from "../secrets/store.ts";
import { openAiCompatible } from "./adapters/openai-compatible.ts";
import type { Adapter } from "./adapters/adapter.ts";
import { Budgets } from "./budget.ts";
import { Catalogue } from "./catalogue.ts";
import type { Cassette } from "./cassette.ts";
import { bundledEmbedder, type BundledEmbedder } from "./embed/bundled.ts";
import { ProviderLayer, type RetryPolicy } from "./layer.ts";
import { Providers } from "./providers.ts";
import { CallRecords } from "./records.ts";
import { TokenCounter } from "./tokens.ts";
import { capSizes } from "./types.ts";

export interface AiOptions {
  /** Replace adapters by id (tests: fakes that never touch the network). */
  adapters?: Record<string, Adapter>;
  /** Record or replay through a cassette (tests, evals and scripts only; never a serving instance). */
  cassette?: Cassette;
  /** Replace the bundled embedder (tests). */
  bundled?: BundledEmbedder;
  /**
   * The per-process-run call cap (AI-20). Scripts and evals get zero calls unless they pass one; the
   * serving instance passes null (no process cap: its jobs and turns carry their own caps).
   */
  processCap?: number | null;
  retry?: RetryPolicy;
  sleep?: (ms: number) => Promise<void>;
}

export interface Ai {
  catalogue: Catalogue;
  providers: Providers;
  budgets: Budgets;
  records: CallRecords;
  tokens: TokenCounter;
  bundled: BundledEmbedder;
  layer: ProviderLayer;
}

export function createAi(
  d: {
    db: DatabaseSync;
    clock: Clock;
    ids: Ids;
    log: Logger;
    secrets: SecretStore;
    modelsDir: string;
    embedThreads?: number;
  },
  opts: AiOptions = {},
): Ai {
  const catalogue = new Catalogue(d.db, d.clock);
  catalogue.seed();
  const budgets = new Budgets(d.db, d.clock, d.ids);
  budgets.ensureInstance();
  const providers = new Providers({ db: d.db, clock: d.clock, ids: d.ids, secrets: d.secrets, catalogue });
  const records = new CallRecords(d.db, d.clock, d.ids);
  const tokens = new TokenCounter(d.db);
  const bundled =
    opts.bundled ??
    bundledEmbedder({
      modelsDir: d.modelsDir,
      ...(d.embedThreads ? { threads: d.embedThreads } : {}),
      onStarted: (info) => d.log.info("bundled embedding model started", info),
    });
  const layer = new ProviderLayer({
    clock: d.clock,
    log: d.log,
    providers,
    catalogue,
    budgets,
    records,
    tokens,
    adapters: { [openAiCompatible.id]: openAiCompatible, ...opts.adapters },
    bundled,
    ...(opts.cassette ? { cassette: opts.cassette } : {}),
    ...(opts.processCap === null ? {} : { processCap: opts.processCap ?? capSizes.script }),
    ...(opts.retry ? { retry: opts.retry } : {}),
    ...(opts.sleep ? { sleep: opts.sleep } : {}),
  });
  return { catalogue, providers, budgets, records, tokens, bundled, layer };
}
