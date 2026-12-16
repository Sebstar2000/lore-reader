// SPDX-License-Identifier: AGPL-3.0-only
// One provider seam (RL2, AI-1, AI-I1; ai-providers acceptance 1): no code outside the provider layer
// imports a provider SDK or an inference runtime, or names a provider endpoint. Checked statically over
// every package, scripts and evals included.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../../..");
const layerDir = path.join(root, "server/src/ai");

/** Provider SDKs and inference runtimes: only the provider layer may load them. */
const sdks = [
  "openai",
  "@anthropic-ai/sdk",
  "@google/genai",
  "@google/generative-ai",
  "@mistralai/mistralai",
  "cohere-ai",
  "groq-sdk",
  "ollama",
  "@huggingface/inference",
  "@huggingface/transformers",
  "@xenova/transformers",
  "onnxruntime-node",
  "onnxruntime-web",
  "ai",
  "@ai-sdk/openai",
  "langchain",
  "@langchain/core",
  "llamaindex",
];

/** Provider endpoints and API paths. */
const endpoints = [
  /\/chat\/completions\b/,
  /["'`]\/embeddings\b/,
  /\/v1\/messages\b/,
  /api\.openai\.com/,
  /api\.anthropic\.com/,
  /generativelanguage\.googleapis\.com/,
  /openrouter\.ai\/api/,
  /:generateContent\b/,
];

const importRe = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']([^"']+)["']/g;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (
      ["node_modules", "build", "dist", ".svelte-kit", "models", "fixtures", "spec"].includes(e.name) ||
      e.name.startsWith(".")
    )
      return [];
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|js|mjs|cjs|svelte)$/.test(e.name) ? [p] : [];
  });
}

describe("one provider seam (AI-1)", { tags: ["repo"] }, () => {
  it("allows provider SDK imports and provider endpoints only inside the provider layer", () => {
    const offenders: string[] = [];
    for (const f of sources(root)) {
      if (f.startsWith(layerDir + path.sep) || f === import.meta.filename) continue;
      const text = readFileSync(f, "utf8");
      const rel = path.relative(root, f);
      for (const m of text.matchAll(importRe)) {
        const spec = m[1]!;
        if (sdks.some((s) => spec === s || spec.startsWith(s + "/"))) offenders.push(`${rel}: imports ${spec}`);
      }
      for (const re of endpoints) if (re.test(text)) offenders.push(`${rel}: names a provider endpoint (${re.source})`);
    }
    expect(offenders).toEqual([]);
  });

  it("is checked against a planted violation", () => {
    const planted = `import OpenAI from "openai";\nawait fetch(base + "/chat/completions");`;
    expect([...planted.matchAll(importRe)].map((m) => m[1])).toContain("openai");
    expect(endpoints.some((re) => re.test(planted))).toBe(true);
  });
});
