// SPDX-License-Identifier: AGPL-3.0-only
// No outbound connections and no user-controlled fetches (SRV-56, SRV-75, P6), checked statically: server
// code may open network connections only in the files listed here, each for a reason the spec allows.
// The web app's third-party asset check (SRV-57) joins this when the web shell exists (M03); until then
// the Content-Security-Policy header (SRV-73) already forbids third-party origins in browsers.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { securityHeaders } from "./http/server.ts";

const srcDir = import.meta.dirname;

/** Files allowed to make outbound requests, and why. */
const allowed: Record<string, string> = {
  "cli.ts": "the container health check calls the local server's /healthz on loopback",
  "http/server.ts": "the web app's page requests call this server's own public API on loopback (WEB-1)",
  "importers/http.ts":
    "public-domain importers an admin enabled reach their source's catalogue and mirror, at URLs from config (LIB-53, C3)",
  "ai/adapters/openai-compatible.ts":
    "AI providers the admin configured, through the provider layer only (P6, RL2, AI-I1)",
};

const network = [
  /\bfetch\s*\(/, // the Fetch API
  /"node:(https|tls|dgram|dns|http2)"/, // client-capable modules the server has no use for
  /\b(https?|net)\.(request|get|connect|createConnection)\s*\(/,
  /import\s*\{[^}]*\b(request|get|connect|createConnection)\b[^}]*\}\s*from\s*"node:(http|net)"/,
  /\bnew\s+WebSocket\b/,
];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "testing" ? [] : files(p);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [p] : [];
  });
}

describe("privacy (SRV-56, SRV-57, SRV-75)", { tags: ["repo"] }, () => {
  it("opens outbound connections only where the spec allows", () => {
    const offenders: string[] = [];
    for (const f of files(srcDir)) {
      const rel = path.relative(srcDir, f);
      const text = readFileSync(f, "utf8");
      // Serving HTTP (node:http's createServer) and parsing addresses (node:net's isIP, BlockList) are fine.
      const lines = text.split("\n").filter((l) => network.some((re) => re.test(l)));
      if (lines.length > 0 && !(rel in allowed)) offenders.push(`${rel}: ${lines[0]!.trim()}`);
    }
    expect(offenders).toEqual([]);
    // The allow list stays honest: each listed file really does connect out.
    for (const rel of Object.keys(allowed)) {
      const text = readFileSync(path.join(srcDir, rel), "utf8");
      expect(
        network.some((re) => re.test(text)),
        rel,
      ).toBe(true);
    }
  });

  it("serves a Content-Security-Policy that allows only the instance's own origin", () => {
    const csp = securityHeaders["content-security-policy"]!;
    expect(csp).not.toMatch(/https?:|\*/);
    expect(csp).toContain("default-src 'self'");
  });
});
