// SPDX-License-Identifier: AGPL-3.0-only
// Boot validation (SRV-13) and environment warnings (SRV-6, SRV-14).
import { accessSync, constants, mkdirSync, readFileSync, statfsSync } from "node:fs";
import path from "node:path";
import { isIP } from "node:net";
import { type Config, type ConfigProblem } from "./load.ts";
import { envName } from "./schema.ts";

const problem = (key: string, message: string): ConfigProblem => ({ key, env: envName(key), message });

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127\.\d+\.\d+\.\d+$/.test(h);
}

/** Values derived from the public URL, so they cannot disagree with it. */
export interface Derived {
  publicOrigin: string;
  /** Cookies carry `Secure` exactly when the public URL is https (SRV-23). */
  cookieSecure: boolean;
  oidcRedirectUri: string;
  loopback: boolean;
}

export function derive(config: Config): Derived {
  const url = new URL(config.publicUrl);
  return {
    publicOrigin: url.origin,
    cookieSecure: url.protocol === "https:",
    oidcRedirectUri: `${url.origin}/auth/oidc/callback`,
    loopback: isLoopbackHost(url.hostname),
  };
}

/** Checks that need only the config and the filesystem. Creates missing data directories. */
export function validateConfig(config: Config): ConfigProblem[] {
  const problems: ConfigProblem[] = [];

  let url: URL | undefined;
  try {
    url = new URL(config.publicUrl);
  } catch {
    problems.push(problem("publicUrl", "must be an absolute URL, for example https://lore.example.org"));
  }
  if (url) {
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      problems.push(problem("publicUrl", "must start with https:// (or http:// on loopback)"));
    } else if (url.protocol === "http:" && !isLoopbackHost(url.hostname) && !config.allowInsecureHttp) {
      problems.push(
        problem("publicUrl", `must use https unless the host is loopback or ${envName("allowInsecureHttp")} is true`),
      );
    }
    if (url.pathname !== "/" || url.search || url.hash) {
      problems.push(problem("publicUrl", "must be the root of a host, with no path (sub-paths are not supported)"));
    }
    if (url.username || url.password) problems.push(problem("publicUrl", "must not contain a user name or password"));
    if (config.oidc.redirectUri !== undefined) {
      const derived = `${url.origin}/auth/oidc/callback`;
      if (config.oidc.redirectUri !== derived) {
        problems.push(problem("oidc.redirectUri", `must equal the derived redirect URI ${derived}`));
      }
    }
  }

  for (const entry of config.server.trustedProxies) {
    const [addr, bits, ...rest] = entry.split("/");
    const family = isIP(addr ?? "");
    const max = family === 6 ? 128 : 32;
    const okBits = bits === undefined || (/^\d+$/.test(bits) && Number(bits) <= max);
    if (family === 0 || !okBits || rest.length > 0) {
      problems.push(problem("server.trustedProxies", `"${entry}" is not an IP address or CIDR range`));
    } else if (bits !== undefined && Number(bits) === 0) {
      problems.push(
        problem("server.trustedProxies", `"${entry}" trusts everyone, so any visitor could claim any address`),
      );
    }
  }

  for (const key of ["gutenbergCatalogUrl", "gutenbergMirrorUrl"] as const) {
    let u: URL | undefined;
    try {
      u = new URL(config.importers[key]);
    } catch {
      u = undefined;
    }
    if (!u || (u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) {
      problems.push(problem(`importers.${key}`, "must be an absolute http(s) URL with no user name or password"));
    }
  }

  if (config.setupToken !== undefined && config.setupToken.length < 16) {
    problems.push(problem("setupToken", "must be at least 16 characters"));
  }

  const dirs: [string, string][] = [
    ["paths.data", config.paths.data],
    ["paths.data", config.paths.configDir],
    ["paths.backups", config.paths.backups],
  ];
  for (const [key, dir] of dirs) {
    try {
      mkdirSync(dir, { recursive: true });
      accessSync(dir, constants.W_OK);
    } catch {
      problems.push(problem(key, `${dir} does not exist and cannot be created, or is not writable`));
    }
  }
  return problems;
}

/** The instance key must be present and well formed whenever encrypted secrets exist (SRV-13, SRV-71). */
export function validateInstanceKey(config: Config, secretsExist: boolean): ConfigProblem[] {
  if (!secretsExist) return [];
  try {
    const key = readFileSync(config.paths.instanceKeyFile, "utf8").trim();
    if (!/^[A-Za-z0-9+/]{43}=$/.test(key)) {
      return [problem("paths.instanceKeyFile", "the instance key file is not a base64-encoded 32-byte key")];
    }
    return [];
  } catch {
    return [
      problem(
        "paths.instanceKeyFile",
        `encrypted secrets exist but the instance key file ${config.paths.instanceKeyFile} is missing or unreadable`,
      ),
    ];
  }
}

const networkFilesystems = new Set([
  "nfs",
  "nfs4",
  "cifs",
  "smb3",
  "smbfs",
  "9p",
  "ceph",
  "glusterfs",
  "fuse.sshfs",
  "fuse.rclone",
  "fuse.s3fs",
  "afs",
]);

/** The filesystem type of the mount holding `dir`, from /proc/self/mountinfo (Linux). */
export function filesystemType(dir: string, mountinfo?: string): string | undefined {
  let text = mountinfo;
  if (text === undefined) {
    try {
      text = readFileSync("/proc/self/mountinfo", "utf8");
    } catch {
      return undefined;
    }
  }
  const target = path.resolve(dir);
  let best: { mount: string; type: string } | undefined;
  for (const line of text.split("\n")) {
    const [left, right] = line.split(" - ");
    if (!left || !right) continue;
    const mount = left.split(" ")[4];
    const type = right.split(" ")[0];
    if (!mount || !type) continue;
    const inside = target === mount || target.startsWith(mount.endsWith("/") ? mount : mount + "/");
    if (inside && (!best || mount.length > best.mount.length)) best = { mount, type };
  }
  return best?.type;
}

export const lowDiskBytes = 1024 ** 3;
export const lowDiskFraction = 0.05;

/** Warnings shown in the startup summary and on the diagnostics page (SRV-6, SRV-14). */
export function environmentWarnings(config: Config, mountinfo?: string): string[] {
  const warnings: string[] = [];
  const fsType = filesystemType(config.paths.data, mountinfo);
  if (fsType && networkFilesystems.has(fsType)) {
    warnings.push(
      `the data directory ${config.paths.data} is on a network filesystem (${fsType}); SQLite needs a local disk`,
    );
  }
  for (const [label, dir] of [
    ["data", config.paths.data],
    ["backups", config.paths.backups],
  ] as const) {
    try {
      const s = statfsSync(dir);
      const free = s.bavail * s.bsize;
      const total = s.blocks * s.bsize;
      if (free < lowDiskBytes || (total > 0 && free / total < lowDiskFraction)) {
        warnings.push(`low disk space in the ${label} directory ${dir}: ${Math.round(free / 1024 ** 2)} MiB free`);
      }
    } catch {
      // Reported by validateConfig.
    }
  }
  const u = new URL(config.publicUrl);
  if (u.protocol === "http:" && !isLoopbackHost(u.hostname)) {
    warnings.push("the public URL uses http on a non-loopback host; sign-in cookies are not protected by TLS");
  }
  // Lore does not serve https itself, so an https public URL means there is a proxy in front.
  if (u.protocol === "https:" && config.server.trustedProxies.length === 0) {
    warnings.push(
      `${envName("server.trustedProxies")} is empty: behind a proxy every visitor then counts as one address, so one stranger's failed sign-ins lock everyone out. Set it to your proxy's address`,
    );
  }
  return warnings;
}
