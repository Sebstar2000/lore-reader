// SPDX-License-Identifier: AGPL-3.0-only
// What an adapter implements. Adapters are the only code that talks to a provider (AI-I1): the layer
// above them applies budgets, caps, retries, fallbacks, records and record/replay.
import type { StructuredMode } from "../catalogue.ts";
import type { PortableSchema } from "../schema.ts";
import type { ChatSettings, Part, StreamEvent, Usage } from "../types.ts";

export interface ChatRequest {
  model: string;
  parts: Part[];
  maxOutputTokens: number;
  settings: ChatSettings;
  /** Structured calls: the schema and how to ask for it. */
  schema?: PortableSchema;
  structuredMode?: StructuredMode;
  /** Ask for a streamed response; otherwise the adapter makes one request and yields its events. */
  streaming: boolean;
}

export interface EmbedRequest {
  model: string;
  texts: string[];
  inputType: "document" | "query";
}

export interface EmbedResult {
  vectors: Float32Array[];
  usage: Usage;
  model: string;
}

/** Where an adapter sends requests and with what key. The key is handed over per call only. */
export interface AdapterTarget {
  baseUrl: string;
  apiKey: string | undefined;
  /** Ask the provider not to store the request (AI-34). */
  noStore: boolean;
}

export interface Adapter {
  readonly id: string;
  /** A streamed chat completion: deltas, then usage, then end. Aborting `signal` aborts the request. */
  stream(target: AdapterTarget, req: ChatRequest, signal: AbortSignal): AsyncIterable<StreamEvent>;
  embed(target: AdapterTarget, req: EmbedRequest, signal: AbortSignal): Promise<EmbedResult>;
}
