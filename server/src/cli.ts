// SPDX-License-Identifier: AGPL-3.0-only
// The `lore` command: the container's entry point.
//   lore serve                 start the server (default)
//   lore check-config          validate the config and print the redacted summary
//   lore backup [reason]       take a backup (server stopped; use the admin API while it runs)
//   lore list-backups          list backups, newest first
//   lore restore <id|path>     restore a backup (server stopped)
//   lore issue-reset-link <username>   print a single-use reset link for a reader (server stopped)
//   lore rotate-instance-key   re-encrypt every stored secret under a new instance key (server stopped)
//   lore config-reference      print the generated config reference (Markdown)
//   lore healthcheck           exit 0 when the local server answers /healthz (the image's health check)
import { startApp } from "./app.ts";
import { restore } from "./backups/restore.ts";
import { listBackupDir } from "./backups/service.ts";
import { formatProblem, loadConfig, processEnv, redactedSummary, type Config } from "./config/load.ts";
import { configReference } from "./config/reference.ts";
import { validateConfig } from "./config/validate.ts";
import { DatabaseLockedError } from "./db/database.ts";
import { MigrationFailedError, SchemaTooNewError } from "./db/migrations.ts";
import { randomIds, systemClock } from "./determinism.ts";
import { BootError, openInstance, type Instance } from "./instance.ts";
import { Accounts } from "./accounts/service.ts";
import { findByIdentifier } from "./accounts/users.ts";
import { Sessions } from "./auth/sessions.ts";
import { derive } from "./config/validate.ts";
import { rotateInstanceKey } from "./secrets/store.ts";
import { createLogger, type Logger, type ProblemSink } from "./log/logger.ts";
import { serverVersion } from "./version.ts";

const usage = `lore ${serverVersion}
Usage: lore [serve | check-config | backup [reason] | list-backups | restore <backup-id-or-path> |
             issue-reset-link <username> | rotate-instance-key | config-reference | healthcheck]`;

function fail(lines: string[]): never {
  for (const l of lines) process.stderr.write(l + "\n");
  process.exit(1);
}

function loadOrExit(): Config {
  const { config, problems } = loadConfig(processEnv());
  if (!config) fail(problems.map(formatProblem));
  return config;
}

function describeBootFailure(e: unknown): string[] {
  if (e instanceof BootError) return e.problems.map(formatProblem);
  if (e instanceof SchemaTooNewError || e instanceof MigrationFailedError || e instanceof DatabaseLockedError) {
    return [`error: ${e.message}`];
  }
  return [`error: ${(e as Error).message}`];
}

async function main(argv: string[]): Promise<void> {
  const [command = "serve", ...args] = argv;
  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(usage + "\n");
    return;
  }
  if (command === "--version" || command === "version") {
    process.stdout.write(serverVersion + "\n");
    return;
  }
  if (command === "config-reference") {
    process.stdout.write(configReference());
    return;
  }

  // The database, backups and books are private to the account the server runs as: other users of the
  // machine cannot read what it creates.
  process.umask(0o077);
  const config = loadOrExit();
  if (command === "healthcheck") {
    const host = ["0.0.0.0", "::", ""].includes(config.server.host) ? "127.0.0.1" : config.server.host;
    const target = `http://${host.includes(":") ? `[${host}]` : host}:${config.server.port}/healthz`;
    const ok = await fetch(target, { signal: AbortSignal.timeout(4000) }).then(
      (r) => r.ok,
      () => false,
    );
    process.exit(ok ? 0 : 1);
  }
  let sink: ProblemSink | undefined;
  const log: Logger = createLogger({ level: config.log.level, clock: systemClock, sink: () => sink });
  const common = { config, clock: systemClock, ids: randomIds, log };

  switch (command) {
    case "serve": {
      // One failed request or background task must not take the whole site down with it.
      process.on("unhandledRejection", (e) => {
        log.error("unhandled rejection", { code: "server.internal", error: e instanceof Error ? e : String(e) });
      });
      let app;
      try {
        app = await startApp({ ...common, attachSink: (s) => (sink = s) });
      } catch (e) {
        fail(describeBootFailure(e));
      }
      const onSignal = (signal: NodeJS.Signals): void => {
        void app.stop(signal).then(() => process.exit(0));
        // Hard stop if the graceful path hangs.
        setTimeout(() => process.exit(1), (config.server.shutdownGraceSeconds + 5) * 1000).unref();
      };
      process.once("SIGTERM", onSignal);
      process.once("SIGINT", onSignal);
      return;
    }
    case "check-config": {
      const problems = validateConfig(config);
      if (problems.length > 0) fail(problems.map(formatProblem));
      process.stdout.write(JSON.stringify(redactedSummary(config), null, 2) + "\n");
      return;
    }
    case "backup": {
      try {
        const instance = await openInstance(common);
        try {
          const id = await instance.backups.backupNow("manual", args.join(" ") || "command line");
          await instance.backups.applyRetention();
          process.stdout.write(id + "\n");
        } finally {
          instance.close();
        }
      } catch (e) {
        if (e instanceof DatabaseLockedError) {
          fail([`error: ${e.message}`, "While the server runs, take a backup from the admin API instead."]);
        }
        fail(describeBootFailure(e));
      }
      return;
    }
    case "list-backups": {
      // Reads the backup directory only: works while the server runs and never touches the database.
      for (const m of await listBackupDir(config.paths.backups)) {
        process.stdout.write(
          `${m.id}\t${m.kind}\tschema ${m.schemaVersion}\t${m.pinned ? "pinned" : ""}\t${m.reason}\n`,
        );
      }
      return;
    }
    case "restore": {
      const ref = args[0];
      if (!ref) fail(["usage: lore restore <backup-id-or-path>", "List backups with: lore list-backups"]);
      try {
        const r = await restore({ ...common, backup: ref });
        process.stdout.write(
          `restored ${r.restored.id} (schema ${r.restored.schemaVersion}, now ${r.schemaVersion})` +
            (r.safetyBackupId ? `; the previous state is in backup ${r.safetyBackupId}` : "") +
            (r.movedAside ? `; the unreadable database was moved to ${r.movedAside}` : "") +
            `; everyone is signed out, and accounts, roles and passwords are as they were on ${r.restored.startedAt}` +
            (r.secretsNeedReentry
              ? "; stored secrets (such as AI provider keys) were encrypted under another instance key and must be entered again"
              : "") +
            (r.instanceKeyCreated
              ? `; a new instance key was created at ${config.paths.instanceKeyFile}: keep a copy of it somewhere safe`
              : "") +
            "\n",
        );
      } catch (e) {
        fail(describeBootFailure(e));
      }
      return;
    }
    case "issue-reset-link": {
      // Account recovery without email (SRV-26): for any reader, so a locked-out sole admin can always get back in.
      const name = args[0];
      if (!name) fail(["usage: lore issue-reset-link <username>"]);
      await withStoppedServer(common, (instance) => {
        const user = findByIdentifier(instance.db, name);
        if (!user) fail([`error: nobody has the username or email "${name}"`]);
        if (user.status === "disabled")
          fail([`error: the account "${name}" is disabled; an admin can turn it back on under Admin, Users`]);
        const accounts = new Accounts({
          db: instance.db,
          sessions: new Sessions(instance.db, systemClock, randomIds, config),
          clock: systemClock,
          ids: randomIds,
          config,
          log,
        });
        const r = accounts.issueResetLink(null, user.id);
        accounts.audit(null, "reset.issue", [r.invite.id, user.id], undefined, { via: "cli" });
        process.stdout.write(
          `${derive(config).publicOrigin}/reset?token=${r.token}\nThis link works once and expires at ${r.invite.expiresAt}.\n`,
        );
      });
      return;
    }
    case "rotate-instance-key": {
      await withStoppedServer(common, (instance) => {
        const r = rotateInstanceKey(instance.db, config.paths.instanceKeyFile, systemClock);
        process.stdout.write(
          `rotated the instance key (new key id ${r.keyId}); re-encrypted ${r.rotated} secrets. Copy the new key file somewhere safe.\n`,
        );
      });
      return;
    }
    default:
      fail([`unknown command: ${command}`, usage]);
  }
}

/** Open the instance for a command that needs the server stopped, explaining the lock if it is not. */
async function withStoppedServer(
  common: Parameters<typeof openInstance>[0],
  fn: (instance: Instance) => void | Promise<void>,
): Promise<void> {
  let instance: Instance;
  try {
    instance = await openInstance(common);
  } catch (e) {
    if (e instanceof DatabaseLockedError) {
      fail([
        `error: ${e.message}`,
        "Stop the server first (docker stop <name>), run this command, then start it again.",
      ]);
    }
    fail(describeBootFailure(e));
  }
  try {
    await fn(instance);
  } finally {
    instance.close();
  }
}

await main(process.argv.slice(2));
