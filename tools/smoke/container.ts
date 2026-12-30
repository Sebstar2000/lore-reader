// SPDX-License-Identifier: AGPL-3.0-only
// Container smoke test (SRV-81, QA smoke suite; blocking from M01). Builds the image, starts it on an
// empty volume with a read-only root filesystem, checks /healthz and the image's own health check,
// completes first-run setup with the token from the log and signs in with both identifiers (M02),
// exercises backup, restore and the reset-link command through the CLI, and checks a graceful stop.
//
//   node tools/smoke/container.ts                 build and test
//   SMOKE_IMAGE=lore-reader:dev node ...          test an existing image
//   DOCKER="sudo docker" SMOKE_BUILD_FLAGS="--network host" node ...
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const docker = (process.env["DOCKER"] ?? "docker").split(" ");
const run = (args: string[], opts: { allowFail?: boolean } = {}): { code: number; out: string } => {
  const r = spawnSync(docker[0]!, [...docker.slice(1), ...args], { encoding: "utf8" });
  const out = (r.stdout ?? "") + (r.stderr ?? "");
  if (r.status !== 0 && !opts.allowFail) throw new Error(`docker ${args.join(" ")} failed (${r.status}):\n${out}`);
  return { code: r.status ?? -1, out: out.trim() };
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const check = (ok: boolean, what: string): void => {
  if (!ok) throw new Error(`smoke: ${what}`);
  console.log(`ok - ${what}`);
};

const tag = randomBytes(4).toString("hex");
const image = process.env["SMOKE_IMAGE"] ?? `lore-reader:smoke-${tag}`;
const volume = `lore-smoke-${tag}`;
const env = ["-e", "LORE_PUBLIC_URL=http://localhost:3000"];
const hardening = ["--read-only", "--tmpfs", "/tmp", "--cap-drop", "ALL", "--security-opt", "no-new-privileges"];
const containers: string[] = [];

async function waitHealthy(name: string, base: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const r = await fetch(`${base}/healthz`).catch(() => undefined);
    if (r?.status === 200) return;
    await sleep(1000);
  }
  throw new Error(`smoke: ${name} never answered /healthz\n${run(["logs", name], { allowFail: true }).out}`);
}

async function start(name: string): Promise<string> {
  run(["run", "-d", "--name", name, ...hardening, "-p", "127.0.0.1::3000", "-v", `${volume}:/data`, ...env, image]);
  containers.push(name);
  const port = run(["port", name, "3000/tcp"]).out.split("\n")[0]!.split(":").pop()!;
  const base = `http://127.0.0.1:${port}`;
  await waitHealthy(name, base);
  return base;
}

/** The commit being tested: the image records it for the source code link (WEB-4). */
const revision =
  process.env["SMOKE_REVISION"] ??
  process.env["GITHUB_SHA"] ??
  spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();

async function main(): Promise<void> {
  if (!process.env["SMOKE_IMAGE"]) {
    const flags = (process.env["SMOKE_BUILD_FLAGS"] ?? "").split(" ").filter(Boolean);
    console.log(`building ${image}`);
    run(["build", ...flags, "--build-arg", `SOURCE_REVISION=${revision}`, "-t", image, "."]);
  }
  run(["volume", "create", volume]);

  const first = `lore-smoke-${tag}-1`;
  const base = await start(first);
  check(true, "starts on an empty volume with a read-only root filesystem");
  check((await (await fetch(`${base}/healthz`)).text()) === "ok", "/healthz answers 200 ok");
  const waiting = await fetch(`${base}/api/v1/books`);
  check(
    waiting.status === 503 && ((await waiting.json()) as { code: string }).code === "setup.required",
    "API routes other than health, meta and setup wait for first-run setup",
  );
  // The web app is in the image and mounted in the same process (WEB-O1).
  const page = await fetch(`${base}/`, { redirect: "manual" });
  check(page.status === 303 && page.headers.get("location") === "/setup", "the web app sends a new instance to setup");
  const setupPage = await fetch(`${base}/setup`);
  const setupHtml = await setupPage.text();
  check(
    setupPage.status === 200 &&
      setupHtml.includes("Set up Lore") &&
      /nonce-/.test(setupPage.headers.get("content-security-policy") ?? ""),
    "the setup page renders with a nonce-based Content Security Policy",
  );
  if (!process.env["SMOKE_IMAGE"]) {
    check(
      setupHtml.includes(`/tree/${revision}"`),
      "every page links to the source of the exact revision the image was built from",
    );
  }
  const asset = /href="\.?(\/_app\/immutable\/[^"]+\.js)"/.exec(setupHtml)?.[1];
  check(asset !== undefined && (await fetch(`${base}${asset}`)).status === 200, "serves the web app's scripts");
  const notices = await fetch(`${base}/_app/third-party-licences.txt`);
  check(notices.status === 200 && (await notices.text()).includes("## svelte - "), "serves its third-party notices");
  const setupLine = run(["logs", first])
    .out.split("\n")
    .find((l) => l.includes("first-run setup: open"));
  const setupToken = /setup\?token=([A-Za-z0-9_-]+)/.exec(setupLine ?? "")?.[1];
  check(setupToken !== undefined, "prints the setup URL with a one-time token");
  const origin = "http://localhost:3000";
  const post = (path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { origin, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const password = "smoke test passphrase";
  const setup = await post("/api/v1/setup", {
    setupToken,
    username: "smoke-admin",
    email: "admin@example.org",
    password,
  });
  check(setup.status === 201, "first-run setup creates the first admin");
  const cookie = (setup.headers.get("set-cookie") ?? "").split(";")[0]!;
  check(
    (await fetch(`${base}/api/v1/admin/diagnostics`, { headers: { cookie } })).status === 200,
    "the admin is signed in after setup",
  );
  check((await post("/api/v1/setup", { setupToken, username: "x", password })).status === 409, "setup happens once");
  for (const identifier of ["Smoke-Admin", "ADMIN@example.org"]) {
    const r = await post("/api/v1/auth/sign-in", { identifier, password });
    check(r.status === 200, `signs in with ${identifier.includes("@") ? "the email address" : "the username"}`);
  }
  const invite = await post("/api/v1/admin/invites", { role: "member" }, { cookie });
  const inviteToken = /token=([A-Za-z0-9_-]+)/.exec(((await invite.json()) as { url: string }).url)?.[1];
  const accepted = await post("/api/v1/auth/invites/accept", {
    token: inviteToken,
    username: "smoke-member",
    password,
  });
  check(accepted.ok, "an invited reader creates an account");
  const meta = (await (await fetch(`${base}/api/v1/meta`)).json()) as { instanceId: string; apiVersions: unknown };
  check(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(meta.instanceId),
    "/api/v1/meta returns the instance id (a UUIDv7)",
  );
  const admin = await fetch(`${base}/api/v1/admin/diagnostics`);
  check(
    admin.status === 401 && admin.headers.get("content-type") === "application/problem+json",
    "admin routes refuse anonymous requests with a problem",
  );
  check(run(["exec", first, "id", "-u"]).out !== "0", "runs as a non-root user");
  check(
    run(["exec", first, "sh", "-c", "command -v npm || command -v pnpm"], { allowFail: true }).code !== 0,
    "ships no package manager",
  );
  check(
    run(["exec", first, "sh", "-c", "find /app/server/src -name '*.test.ts' -o -name testing"]).out === "",
    "ships no tests or test harness",
  );
  let health = "";
  for (let i = 0; i < 30 && health !== "healthy"; i++) {
    health = run(["inspect", "--format", "{{.State.Health.Status}}", first]).out;
    if (health !== "healthy") await sleep(1000);
  }
  check(health === "healthy", "the image's own health check passes");
  const locked = run(["exec", first, "node", "/app/server/src/cli.ts", "backup"], { allowFail: true });
  check(
    locked.code !== 0 && /another process is using the database/.test(locked.out),
    "a second process refuses the database",
  );

  run(["stop", "--timeout", "20", first]);
  const exit = run(["inspect", "--format", "{{.State.ExitCode}}", first]).out;
  const logs = run(["logs", first]).out;
  check(exit === "0" && logs.includes('"msg":"stopped"'), "stops gracefully on SIGTERM with exit code 0");
  check(
    logs.split("\n").every((l) => l.startsWith("{")),
    "logs are JSON lines",
  );

  const once = (args: string[]): { code: number; out: string } =>
    run(["run", "--rm", ...hardening, "-v", `${volume}:/data`, ...env, image, ...args], { allowFail: true });
  const backup = once(["backup", "smoke"]);
  const backupId = backup.out.split("\n").pop()!;
  check(backup.code === 0 && /-manual-/.test(backupId), "the backup command takes a backup");
  const restored = once(["restore", backupId]);
  check(restored.code === 0 && restored.out.includes(`restored ${backupId}`), "the restore command restores it");
  const reset = once(["issue-reset-link", "smoke-admin"]);
  const resetToken = /\/reset\?token=([A-Za-z0-9_-]+)/.exec(reset.out)?.[1];
  check(reset.code === 0 && resetToken !== undefined, "the issue-reset-link command prints a reset link for an admin");

  const memberReset = once(["issue-reset-link", "smoke-member"]);
  check(memberReset.code === 0 && /\/reset\?token=/.test(memberReset.out), "and for a member");

  const second = `lore-smoke-${tag}-2`;
  const base2 = await start(second);
  const meta2 = (await (await fetch(`${base2}/api/v1/meta`)).json()) as { instanceId: string };
  check(meta2.instanceId === meta.instanceId, "restarts on the restored volume as the same instance");
  const resetRes = await fetch(`${base2}/api/v1/auth/reset`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ token: resetToken, password: "a recovered passphrase" }),
  });
  check(resetRes.status === 200, "the reset link sets a new password and signs the admin in");
  console.log("smoke: passed");
}

try {
  await main();
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  for (const c of containers) run(["rm", "-f", c], { allowFail: true });
  run(["volume", "rm", "-f", volume], { allowFail: true });
  if (!process.env["SMOKE_IMAGE"]) run(["rmi", image], { allowFail: true });
}
