// SPDX-License-Identifier: AGPL-3.0-only
// The prompt-tuning environment (QA-40a): a local web tool that takes a scenario, shows the assembled
// context and persona instructions, runs it dry, replayed or live against one or more binding profiles
// (live runs with a spend cap and a call cap), shows the answers side by side with their check
// results, and saves a chosen answer as a handcrafted case or the run's recording as a cassette.
// Templates are data and are read on every request, so an edit (here or in an editor) needs no restart.
//
// It listens on 127.0.0.1 only, and every API call needs the random token printed at start-up, so a
// web page elsewhere cannot make it spend money.
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse, stringify } from "yaml";
import type { Adapter } from "@lore/server/src/ai/adapters/adapter.ts";
import { isHarnessError } from "../errors.ts";
import { assertWritable, dirs, repoTree, type EvalTree } from "../paths.ts";
import { personaDirs } from "../prompts.ts";
import { cassetteFile, prepare, run } from "../run.ts";
import { loadProfiles, sameFamily, type Profile } from "../runtime.ts";
import { asScenario, loadScenarios, schemaErrors, type GoldItem, type Scenario } from "../scenario.ts";

export interface TunerOptions {
  tree: EvalTree;
  corpus?: string;
  port?: number;
  /** Tests: extra profiles, environment and a network adapter stand-in. */
  profiles?: Map<string, Profile>;
  env?: NodeJS.ProcessEnv;
  adapter?: Adapter;
}

export interface Tuner {
  url: string;
  token: string;
  port: number;
  close(): Promise<void>;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json"))
    throw new HttpError(415, "send application/json");
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > 2_000_000) throw new HttpError(413, "too large");
    chunks.push(c);
  }
  const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as unknown;
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new HttpError(400, "send a JSON object");
  return v as Record<string, unknown>;
}

/** A scenario from the editor: YAML or JSON text, or an object. */
function scenarioFrom(v: unknown): Scenario {
  const value = typeof v === "string" ? (parse(v) as unknown) : v;
  return asScenario(value, "the edited scenario");
}

const safeName = (s: string): string => {
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(s)) throw new HttpError(400, `bad name ${s}`);
  return s;
};

export async function startTuner(o: TunerOptions): Promise<Tuner> {
  const token = randomBytes(18).toString("base64url");
  const session = mkdtempSync(path.join(tmpdir(), "lore-tune-"));
  const profiles = (): Map<string, Profile> => new Map([...loadProfiles(), ...(o.profiles ?? [])]);
  const env = o.env ?? process.env;
  const page = readFileSync(path.join(import.meta.dirname, "page.html"), "utf8");
  let origin = "";

  const pick = (names: unknown): Profile[] => {
    if (!Array.isArray(names) || names.length === 0) throw new HttpError(400, "choose at least one profile");
    const all = profiles();
    return names.map((n) => {
      const p = all.get(String(n));
      if (!p) throw new HttpError(400, `no profile ${String(n)}`);
      return p;
    });
  };

  const runOne = async (s: Scenario, mode: "replay" | "live", p: Profile, b: Record<string, unknown>) => {
    const file = path.join(session, `${s.id}.json`);
    writeFileSync(file, JSON.stringify(s));
    const recordDir = path.join(session, "recorded", mode === "live" ? randomBytes(4).toString("hex") : "none");
    try {
      const report = await run({
        tree: o.tree,
        mode,
        profile: p,
        scenarios: [{ scenario: s, file }],
        samples: Number(b["samples"] ?? 1),
        ...(mode === "live" ? { budget: Number(b["budget"]), maxCalls: Number(b["maxCalls"]) } : {}),
        ...(o.corpus ? { corpus: o.corpus } : {}),
        recordDir,
        write: true,
        ...(o.env ? { env: o.env } : {}),
        ...(o.adapter ? { adapter: o.adapter } : {}),
      });
      const r = report.scenarios[0]!;
      return {
        profile: p.name,
        labels: report.labels,
        runId: report.runId,
        recording: mode === "live" ? path.basename(recordDir) : null,
        calls: report.calls,
        status: r.status,
        reasons: r.reasons,
        samples: r.samples,
      };
    } catch (e) {
      if (isHarnessError(e))
        return { profile: p.name, status: "error", reasons: [`${e.code}: ${e.message}`], samples: [] };
      throw e;
    }
  };

  const routes: Record<string, (req: IncomingMessage, url: URL) => Promise<unknown>> = {
    "GET /api/state": async () => ({
      tree: o.tree.local ? "local corpus" : "repository",
      scenarios: loadScenarios(o.tree).map(({ scenario, file }) => ({
        id: scenario.id,
        suite: scenario.suite,
        text: readFileSync(file, "utf8"),
      })),
      profiles: [...profiles().values()].map((p) => ({
        name: p.name,
        description: p.description ?? "",
        scripted: p.scripted === true,
        sameFamily: sameFamily(p),
        liveReady:
          p.scripted === true ||
          [p.chat, p.judge].every((r) => !!(r.baseUrlEnv && env[r.baseUrlEnv] && r.keyEnv && env[r.keyEnv])),
      })),
      templates: [
        ...new Set(
          personaDirs(o.tree)
            .filter(existsSync)
            .flatMap((d) => readdirSync(d))
            .filter((f) => f.endsWith(".md"))
            .map((f) => f.slice(0, -3)),
        ),
      ].sort(),
    }),
    "POST /api/dry": async (req) => {
      const s = scenarioFrom((await body(req))["scenario"]);
      const p = await prepare(s, o.tree, o.corpus);
      return {
        boundary: p.boundary.point ?? "whole",
        persona: p.ctx.persona,
        parts: p.ctx.parts,
        trace: p.ctx.trace,
        tokens: p.ctx.tokens,
        lint: p.lint,
      };
    },
    "POST /api/run": async (req) => {
      const b = await body(req);
      const s = scenarioFrom(b["scenario"]);
      const mode = b["mode"] === "live" ? "live" : "replay";
      const results = [];
      // One profile after another, so the caps hold per profile and answers line up side by side.
      for (const p of pick(b["profiles"])) results.push(await runOne(s, mode, p, b));
      return { mode, results };
    },
    "POST /api/save-gold": async (req) => {
      const b = await body(req);
      const s = scenarioFrom(b["scenario"]);
      const committed = loadScenarios(o.tree).find((x) => x.scenario.id === s.id);
      const same = committed && JSON.stringify(committed.scenario) === JSON.stringify(s);
      mkdirSync(dirs(o.tree).gold, { recursive: true });
      const n =
        readdirSync(dirs(o.tree).gold, { withFileTypes: true }).filter((f) => f.name.startsWith(`${s.id}.`)).length + 1;
      const verdict = b["verdict"] === "reject" ? "reject" : "expect";
      const item: GoldItem = {
        id: `${s.id}.${verdict}-${String(n).padStart(2, "0")}`,
        scenario: same ? s.id : s,
        answer: String(b["answer"] ?? ""),
        verdict,
        labels: (b["labels"] ?? {}) as GoldItem["labels"],
        why: String(b["why"] ?? ""),
        labeller: "owner",
        status: "confirmed",
        createdAt: new Date().toISOString(),
        source: String(b["source"] ?? "handwritten"),
      };
      const errors = schemaErrors("gold", item);
      if (errors.length) throw new HttpError(400, errors.join("; "));
      const file = path.join(dirs(o.tree).gold, `${item.id}.yaml`);
      assertWritable(o.tree, file);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `# SPDX-License-Identifier: AGPL-3.0-only\n${stringify(item)}`);
      return { id: item.id, file: path.relative(path.dirname(dirs(o.tree).gold), file) };
    },
    "POST /api/save-scenario": async (req) => {
      const s = scenarioFrom((await body(req))["scenario"]);
      const file = path.join(dirs(o.tree).scenarios, safeName(s.suite), `${safeName(s.id)}.yaml`);
      assertWritable(o.tree, file);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `# SPDX-License-Identifier: AGPL-3.0-only\n${stringify(s)}`);
      loadScenarios(o.tree);
      return { file: path.relative(path.dirname(dirs(o.tree).scenarios), file) };
    },
    "POST /api/save-cassette": async (req) => {
      const b = await body(req);
      const s = scenarioFrom(b["scenario"]);
      const profile = safeName(String(b["profile"]));
      const recording = String(b["recording"] ?? "");
      if (!/^[0-9a-f]{8}$/.test(recording)) throw new HttpError(400, "no such recording");
      const from = path.join(session, "recorded", recording, s.suite, `${s.id}.${profile}.jsonl`);
      if (!existsSync(from)) throw new HttpError(404, "no such recording");
      const to = cassetteFile(o.tree, s, profile);
      assertWritable(o.tree, to);
      mkdirSync(path.dirname(to), { recursive: true });
      copyFileSync(from, to);
      return { file: path.relative(path.dirname(dirs(o.tree).cassettes), to) };
    },
    "GET /api/template": async (_req, url) => {
      const name = safeName(url.searchParams.get("name") ?? "");
      for (const d of personaDirs(o.tree)) {
        const f = path.join(d, `${name}.md`);
        if (existsSync(f)) return { name, text: readFileSync(f, "utf8") };
      }
      throw new HttpError(404, "no such template");
    },
    "PUT /api/template": async (req) => {
      const b = await body(req);
      const name = safeName(String(b["name"]));
      // A corpus overrides in its own prompts directory; in the repository the template is edited where it lives.
      const home =
        o.tree.root === repoTree.root
          ? personaDirs(o.tree).find((d) => existsSync(path.join(d, `${name}.md`)))
          : undefined;
      const file = path.join(home ?? dirs(o.tree).prompts, `${name}.md`);
      assertWritable(o.tree, file);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, String(b["text"] ?? ""));
      return { name };
    },
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? "/", origin);
        if (req.method === "GET" && url.pathname === "/") {
          if (url.searchParams.get("token") !== token) throw new HttpError(403, "open the address printed at start-up");
          res.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy":
              "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
            "referrer-policy": "no-referrer",
          });
          res.end(page);
          return;
        }
        const route = routes[`${req.method} ${url.pathname}`];
        if (!route) throw new HttpError(404, "not found");
        if (req.headers["x-tune-token"] !== token) throw new HttpError(403, "missing or wrong token");
        const from = req.headers.origin;
        if (from !== undefined && from !== origin) throw new HttpError(403, "cross-origin request refused");
        json(res, 200, await route(req, url));
      } catch (e) {
        const status = e instanceof HttpError ? e.status : isHarnessError(e) ? 400 : 500;
        json(res, status, {
          error: isHarnessError(e) ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e),
        });
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(o.port ?? 0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  origin = `http://127.0.0.1:${port}`;
  return {
    url: `${origin}/?token=${token}`,
    token,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          rmSync(session, { recursive: true, force: true });
          resolve();
        });
      }),
  };
}
