// SPDX-License-Identifier: AGPL-3.0-only
// Test helpers: a temp copy of the eval tree, a local OpenAI-compatible stand-in server (never a real
// provider), and a scripted adapter whose answers a test chooses.
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Adapter, ChatRequest } from "@lore/server/src/ai/adapters/adapter.ts";
import type { StreamEvent } from "@lore/server/src/ai/types.ts";
import { evalsDir, type EvalTree } from "./paths.ts";
import type { Profile } from "./runtime.ts";

/** A writable copy of the committed eval data in a temp directory. */
export function tempTree(local = false): EvalTree & { cleanup(): void } {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "lore-evals-tree-")));
  for (const d of ["suites", "scenarios", "gold", "prompts", "cassettes", "snapshots", "baselines"]) {
    const from = path.join(evalsDir, d);
    // A directory with nothing committed in it (no baseline yet) does not exist in a fresh clone.
    if (existsSync(from)) cpSync(from, path.join(root, d), { recursive: true });
    else mkdirSync(path.join(root, d), { recursive: true });
  }
  return { root, local, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** An adapter whose chat answers come from a function; judges pass unless `judge` says otherwise. */
export function answering(
  answer: (req: ChatRequest, n: number) => string,
  judge: (req: ChatRequest) => Record<string, string> = (req) =>
    req.schema?.type === "object" && "better" in req.schema.properties
      ? { better: "A", reason: "test" }
      : { verdict: "pass", reason: "test" },
): Adapter & { calls: ChatRequest[] } {
  const calls: ChatRequest[] = [];
  let n = 0;
  return {
    id: "openai-compatible",
    calls,
    async *stream(_t, req): AsyncIterable<StreamEvent> {
      calls.push(req);
      const text = req.schema ? JSON.stringify(judge(req)) : answer(req, n++);
      yield { type: "delta", text };
      yield { type: "usage", usage: { inputTokens: 100, cachedTokens: 0, outputTokens: 20, exact: true } };
      yield { type: "end", finishReason: "stop", model: req.model };
    },
    embed: () => Promise.reject(new Error("no embeddings")),
  };
}

/** A local stand-in for an OpenAI-compatible provider (127.0.0.1 only; nothing leaves the machine). */
export async function standInProvider(): Promise<{ url: string; requests: unknown[]; close(): Promise<void> }> {
  const requests: unknown[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString("utf8")));
    req.on("end", () => {
      const b = JSON.parse(body) as { stream?: boolean; response_format?: unknown; messages: { content: string }[] };
      requests.push({ url: req.url, auth: req.headers.authorization, body: b });
      const content = b.response_format
        ? JSON.stringify({ verdict: "pass", reason: "stand-in judge" })
        : "The book has not said so yet [1].";
      const usage = { prompt_tokens: 500, completion_tokens: 20 };
      if (b.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta: object, finish: string | null) =>
          `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "stand-in", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        res.write(chunk({ content }, null));
        res.write(chunk({}, "stop"));
        res.write(
          `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "stand-in", choices: [], usage })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "x",
          object: "chat.completion",
          model: "stand-in",
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
          usage,
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  return { url, requests, close: () => new Promise<void>((r) => server.close(() => r())) };
}

export const liveProfile = (over: Partial<Profile> = {}): Profile => ({
  name: "stand-in",
  chat: {
    model: "chat-x",
    family: "family-a",
    prices: { input: 1, output: 4 },
    baseUrlEnv: "T_URL",
    keyEnv: "T_KEY",
    trainsOnInputs: "no",
  },
  judge: {
    model: "judge-y",
    family: "family-b",
    prices: { input: 1, output: 4 },
    baseUrlEnv: "T_URL",
    keyEnv: "T_KEY",
    trainsOnInputs: "no",
  },
  ...over,
});
