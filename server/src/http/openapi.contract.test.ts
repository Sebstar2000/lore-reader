// SPDX-License-Identifier: AGPL-3.0-only
// The OpenAPI contract test (SRV-59, acceptance 17): the server's route table and api/openapi.yaml must
// list the same operations with the same access levels, every error code the server can send must be
// documented, and real responses must validate against the described schemas.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import type { App } from "../app.ts";
import { startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import type { Principal } from "./router.ts";

const apiDir = path.resolve(import.meta.dirname, "../../../api");
const srcDir = path.resolve(import.meta.dirname, "..");

interface Operation {
  operationId: string;
  "x-lore-access": string;
  responses: Record<string, { $ref?: string; content?: Record<string, { schema: unknown }> }>;
}
type Doc = { paths: Record<string, Record<string, Operation>>; components: { schemas: Record<string, unknown> } };

const doc = parse(readFileSync(path.join(apiDir, "openapi.yaml"), "utf8")) as Doc;
const methods = ["get", "post", "put", "patch", "delete"];

let app: App;
let t: TestEnv;
const admin: Principal = { kind: "user", userId: "u-admin", role: "admin" };

beforeAll(async () => {
  t = testEnv();
  app = await startTestApp(t, { authenticate: (req) => (req.headers["x-test-as"] === "admin" ? admin : null) });
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

function ajvFor(): InstanceType<typeof Ajv2020> {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  ajv.addFormat("uri", (s: string) => URL.canParse(s));
  ajv.addFormat("date-time", (s: string) => !Number.isNaN(Date.parse(s)) && /T.*Z$/.test(s));
  ajv.addSchema({ $id: "openapi", components: doc.components } as object);
  return ajv;
}

/** Rewrite `#/components/...` refs to the registered document. */
function resolveRefs(schema: unknown): unknown {
  return JSON.parse(JSON.stringify(schema).replace(/"#\/components\//g, '"openapi#/components/'));
}

describe("OpenAPI contract (SRV-59)", { tags: ["integration"] }, () => {
  it("lists exactly the server's routes, with the same access levels", () => {
    const fromSpec = Object.entries(doc.paths)
      .flatMap(([p, item]) =>
        Object.entries(item)
          .filter(([m]) => methods.includes(m))
          .map(([m, op]) => `${m.toUpperCase()} ${p} ${op["x-lore-access"]} ${op.operationId}`),
      )
      .sort();
    const fromServer = app.router.routes.map((r) => `${r.method} ${r.path} ${r.access} ${r.operationId}`).sort();
    expect(fromServer).toEqual(fromSpec);
  });

  it("documents a Problem response for every operation", () => {
    for (const item of Object.values(doc.paths)) {
      for (const [m, op] of Object.entries(item)) {
        if (!methods.includes(m) || op.operationId === "health") continue;
        expect(op.responses["default"]?.$ref, op.operationId).toBe("#/components/responses/Problem");
      }
    }
  });

  it("documents every error code the server can send in api/errors.md", () => {
    const docs = readFileSync(path.join(apiDir, "errors.md"), "utf8");
    const codes = new Set<string>();
    const scan = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) scan(p);
        else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")) {
          const text = readFileSync(p, "utf8");
          for (const m of text.matchAll(/ProblemError\(\s*\d+,\s*"([a-z.-]+)"/g)) codes.add(m[1]!);
        }
      }
    };
    scan(srcDir);
    expect(codes.size).toBeGreaterThan(5);
    for (const code of codes) {
      expect(docs, `api/errors.md should document ${code}`).toContain("`" + code + "`");
      expect(docs).toContain(`## ${code.replace(/\./g, "-")}`);
    }
  });

  it("real responses validate against the described schemas", async () => {
    const ajv = ajvFor();
    const base = `http://127.0.0.1:${app.port()}`;
    await app.instance.backups.backupNow("manual", "contract");
    const cases: { method: string; path: string; specPath: string; as?: string; body?: unknown }[] = [
      { method: "GET", path: "/api/v1/meta", specPath: "/api/v1/meta" },
      { method: "GET", path: "/api/v1/admin/diagnostics", specPath: "/api/v1/admin/diagnostics", as: "admin" },
      {
        method: "GET",
        path: "/api/v1/admin/diagnostics/bundle",
        specPath: "/api/v1/admin/diagnostics/bundle",
        as: "admin",
      },
      { method: "GET", path: "/api/v1/admin/backups", specPath: "/api/v1/admin/backups", as: "admin" },
      { method: "GET", path: "/api/v1/admin/backups?limit=0", specPath: "/api/v1/admin/backups", as: "admin" },
      { method: "GET", path: "/api/v1/admin/backups", specPath: "/api/v1/admin/backups" },
      {
        method: "POST",
        path: "/api/v1/admin/backups",
        specPath: "/api/v1/admin/backups",
        as: "admin",
        body: { reason: "c" },
      },
      {
        method: "PUT",
        path: "/api/v1/admin/backups/nope/pin",
        specPath: "/api/v1/admin/backups/{backupId}/pin",
        as: "admin",
        body: { pinned: true },
      },
    ];
    for (const c of cases) {
      const res = await fetch(base + c.path, {
        method: c.method,
        headers: {
          ...(c.as ? { "x-test-as": c.as } : {}),
          ...(c.body ? { "content-type": "application/json" } : {}),
        },
        ...(c.body ? { body: JSON.stringify(c.body) } : {}),
      });
      const op = doc.paths[c.specPath]![c.method.toLowerCase()]!;
      const response = op.responses[String(res.status)] ?? op.responses["default"]!;
      const contentType = (res.headers.get("content-type") ?? "").split(";")[0]!;
      const content = response.$ref
        ? { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } }
        : response.content!;
      expect(Object.keys(content), `${c.method} ${c.path} -> ${res.status}`).toContain(contentType);
      const validate = ajv.compile(resolveRefs(content[contentType]!.schema) as object);
      const body: unknown = await res.json();
      expect(validate(body), `${c.method} ${c.path} -> ${res.status}: ${JSON.stringify(validate.errors)}`).toBe(true);
    }
  });

  it("uses camelCase for every described property (SRV-65)", () => {
    const bad: string[] = [];
    const walk = (node: unknown, at: string): void => {
      if (!node || typeof node !== "object") return;
      const props = (node as { properties?: Record<string, unknown> }).properties;
      if (props) for (const k of Object.keys(props)) if (!/^[a-z][a-zA-Z0-9]*$/.test(k)) bad.push(`${at}.${k}`);
      for (const [k, v] of Object.entries(node)) walk(v, `${at}/${k}`);
    };
    walk(doc, "");
    expect(bad).toEqual([]);
  });
});
