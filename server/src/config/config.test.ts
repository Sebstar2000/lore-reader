// SPDX-License-Identifier: AGPL-3.0-only
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeTemp, tempDir } from "../testing/harness.ts";
import { formatProblem, loadConfig, redactedSummary, type Config } from "./load.ts";
import { envName } from "./schema.ts";
import { derive, environmentWarnings, filesystemType, validateConfig, validateInstanceKey } from "./validate.ts";

const dirs: string[] = [];
const dir = (): string => {
  const d = tempDir();
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) {
    chmodSync(d, 0o755);
    removeTemp(d);
  }
});

function load(env: Record<string, string>, file?: string): ReturnType<typeof loadConfig> {
  return loadConfig(env, file ? { file } : {});
}

describe("config loading (SRV-10)", { tags: ["unit"] }, () => {
  it("maps keys to LORE_ variables with __ for nesting", () => {
    expect(envName("publicUrl")).toBe("LORE_PUBLIC_URL");
    expect(envName("server.trustedProxies")).toBe("LORE_SERVER__TRUSTED_PROXIES");
    expect(envName("rateLimit.perAddressPerMinute")).toBe("LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE");
  });

  it("applies defaults, then the file, then the environment", () => {
    const d = dir();
    const file = path.join(d, "lore.toml");
    writeFileSync(file, `publicUrl = "https://file.example"\n[server]\nport = 4000\nhost = "127.0.0.1"\n`);
    const r = load({ LORE_SERVER__PORT: "5000", LORE_PATHS__DATA: d }, file);
    expect(r.problems).toEqual([]);
    expect(r.config!.publicUrl).toBe("https://file.example");
    expect(r.config!.server.port).toBe(5000);
    expect(r.config!.server.host).toBe("127.0.0.1");
    expect(r.config!.server.shutdownGraceSeconds).toBe(10);
    expect(r.sources).toMatchObject({ publicUrl: "file", "server.port": "env", "server.host": "file" });
    expect(r.config!.paths.backups).toBe(path.join(d, "backups"));
  });

  it("reads the file from <data>/config/lore.toml by default", () => {
    const d = dir();
    mkdirSync(path.join(d, "config"));
    writeFileSync(path.join(d, "config", "lore.toml"), `publicUrl = "https://lore.example"\n`);
    const r = load({ LORE_PATHS__DATA: d });
    expect(r.config!.publicUrl).toBe("https://lore.example");
    expect(r.config!.paths.configFile).toBe(path.join(d, "config", "lore.toml"));
  });

  it("parses lists, booleans and integers from the environment", () => {
    const r = load({
      LORE_PUBLIC_URL: "http://lore.lan",
      LORE_ALLOW_INSECURE_HTTP: "true",
      LORE_SERVER__TRUSTED_PROXIES: "10.0.0.1, 192.168.0.0/16",
      LORE_PATHS__DATA: dir(),
    });
    expect(r.config!.allowInsecureHttp).toBe(true);
    expect(r.config!.server.trustedProxies).toEqual(["10.0.0.1", "192.168.0.0/16"]);
  });

  it("names the key and variable for every problem, one line each", () => {
    const d = dir();
    const file = path.join(d, "lore.toml");
    writeFileSync(file, `[server]\nprot = 1\n`);
    const r = load({ LORE_SERVER__PORT: "eighty", LORE_TYPO: "x", LORE_LOG__LEVEL: "loud" }, file);
    expect(r.config).toBeUndefined();
    const lines = r.problems.map(formatProblem);
    expect(lines).toContain("config error: server.prot (LORE_SERVER__PROT): unknown option in " + file);
    expect(lines).toContain("config error: (environment) (LORE_TYPO): unknown environment variable");
    expect(lines).toContain("config error: server.port (LORE_SERVER__PORT): must be a whole number");
    expect(lines).toContain("config error: log.level (LORE_LOG__LEVEL): must be one of debug, info, warn, error");
    expect(lines).toContain("config error: publicUrl (LORE_PUBLIC_URL): is required");
  });

  it("redacts nothing it does not need to, and lists every path", () => {
    const r = load({ LORE_PUBLIC_URL: "https://lore.example", LORE_PATHS__DATA: "/srv/lore" });
    const s = redactedSummary(r.config!);
    expect(s["paths.database"]).toBe("/srv/lore/lore.db");
    expect(s["publicUrl"]).toBe("https://lore.example");
  });
});

describe("boot validation (SRV-13, acceptance 8)", { tags: ["unit"] }, () => {
  const cfg = (env: Record<string, string>): Config => {
    const r = load({ LORE_PATHS__DATA: dir(), ...env });
    if (!r.config) throw new Error(JSON.stringify(r.problems));
    return r.config;
  };
  const keys = (c: Config): string[] => validateConfig(c).map((p) => `${p.key} ${p.env}`);

  it("accepts https, and http on loopback", () => {
    expect(validateConfig(cfg({ LORE_PUBLIC_URL: "https://lore.example" }))).toEqual([]);
    expect(validateConfig(cfg({ LORE_PUBLIC_URL: "http://localhost:3000" }))).toEqual([]);
    expect(validateConfig(cfg({ LORE_PUBLIC_URL: "http://127.0.0.1:3000" }))).toEqual([]);
    expect(validateConfig(cfg({ LORE_PUBLIC_URL: "http://[::1]:3000" }))).toEqual([]);
  });

  it("refuses a relative public URL", () => {
    expect(keys(cfg({ LORE_PUBLIC_URL: "/lore" }))).toEqual(["publicUrl LORE_PUBLIC_URL"]);
  });

  it("refuses http on a non-loopback host unless allowed", () => {
    expect(keys(cfg({ LORE_PUBLIC_URL: "http://lore.example" }))).toEqual(["publicUrl LORE_PUBLIC_URL"]);
    expect(validateConfig(cfg({ LORE_PUBLIC_URL: "http://lore.lan", LORE_ALLOW_INSECURE_HTTP: "1" }))).toEqual([]);
  });

  it("refuses a sub-path (SRV-9)", () => {
    expect(keys(cfg({ LORE_PUBLIC_URL: "https://example.org/lore" }))).toEqual(["publicUrl LORE_PUBLIC_URL"]);
  });

  it("refuses a mismatched OIDC redirect override", () => {
    const c = cfg({ LORE_PUBLIC_URL: "https://lore.example", LORE_OIDC__REDIRECT_URI: "https://other.example/cb" });
    expect(keys(c)).toEqual(["oidc.redirectUri LORE_OIDC__REDIRECT_URI"]);
    const ok = cfg({
      LORE_PUBLIC_URL: "https://lore.example",
      LORE_OIDC__REDIRECT_URI: "https://lore.example/auth/oidc/callback",
    });
    expect(validateConfig(ok)).toEqual([]);
  });

  it("refuses a malformed trusted proxy", () => {
    const c = cfg({ LORE_PUBLIC_URL: "https://lore.example", LORE_SERVER__TRUSTED_PROXIES: "10.0.0.0/40,proxy" });
    expect(validateConfig(c)).toHaveLength(2);
  });

  it("refuses to trust every address as a proxy, and warns when https has no proxy named", () => {
    const https = { LORE_PUBLIC_URL: "https://lore.example" };
    expect(keys(cfg({ ...https, LORE_SERVER__TRUSTED_PROXIES: "0.0.0.0/0" }))).toHaveLength(1);
    expect(keys(cfg({ ...https, LORE_SERVER__TRUSTED_PROXIES: "::/0" }))).toHaveLength(1);
    const warned = (c: Config): boolean => environmentWarnings(c).some((w) => w.includes("TRUSTED_PROXIES"));
    expect(warned(cfg(https))).toBe(true);
    expect(warned(cfg({ ...https, LORE_SERVER__TRUSTED_PROXIES: "10.0.0.2" }))).toBe(false);
    expect(warned(cfg({ LORE_PUBLIC_URL: "http://localhost:3000" }))).toBe(false);
  });

  it("refuses an unwritable data directory", () => {
    if (process.getuid?.() === 0) return; // root can write anywhere; the container runs as non-root
    const d = dir();
    chmodSync(d, 0o500);
    const c = load({ LORE_PUBLIC_URL: "https://lore.example", LORE_PATHS__DATA: path.join(d, "sub") }).config!;
    expect(keys(c)).toContain("paths.data LORE_PATHS__DATA");
  });

  it("refuses a backup path that cannot be created", () => {
    const d = dir();
    writeFileSync(path.join(d, "file"), "");
    const c = cfg({ LORE_PUBLIC_URL: "https://lore.example", LORE_PATHS__BACKUPS: path.join(d, "file", "backups") });
    expect(keys(c)).toEqual(["paths.backups LORE_PATHS__BACKUPS"]);
  });

  it("needs the instance key only when secrets exist", () => {
    const c = cfg({ LORE_PUBLIC_URL: "https://lore.example" });
    expect(validateInstanceKey(c, false)).toEqual([]);
    expect(validateInstanceKey(c, true).map((p) => p.env)).toEqual(["LORE_PATHS__INSTANCE_KEY_FILE"]);
    mkdirSync(path.dirname(c.paths.instanceKeyFile), { recursive: true });
    writeFileSync(c.paths.instanceKeyFile, "not a key");
    expect(validateInstanceKey(c, true)).toHaveLength(1);
    writeFileSync(c.paths.instanceKeyFile, Buffer.alloc(32, 7).toString("base64"));
    expect(validateInstanceKey(c, true)).toEqual([]);
  });

  it("derives cookie security and the OIDC redirect from the public URL", () => {
    expect(derive(cfg({ LORE_PUBLIC_URL: "https://lore.example" }))).toEqual({
      publicOrigin: "https://lore.example",
      cookieSecure: true,
      oidcRedirectUri: "https://lore.example/auth/oidc/callback",
      loopback: false,
    });
    expect(derive(cfg({ LORE_PUBLIC_URL: "http://localhost:3000" })).cookieSecure).toBe(false);
  });

  it("warns when the data directory is on a network filesystem (SRV-6)", () => {
    const c = cfg({ LORE_PUBLIC_URL: "https://lore.example" });
    const mountinfo = [
      `22 1 0:21 / / rw - ext4 /dev/sda1 rw`,
      `40 22 0:40 / ${c.paths.data} rw - nfs4 server:/export rw`,
    ].join("\n");
    expect(filesystemType(c.paths.data, mountinfo)).toBe("nfs4");
    expect(environmentWarnings(c, mountinfo).some((w) => w.includes("network filesystem"))).toBe(true);
    expect(environmentWarnings(c, `22 1 0:21 / / rw - ext4 /dev/sda1 rw`).some((w) => w.includes("network"))).toBe(
      false,
    );
  });
});
