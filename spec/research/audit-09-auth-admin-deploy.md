# Audit 09: Auth, users, admin and deployment

Phase 1 audit report (Sonnet subagent). Generic language; no copyrighted material.

## What it does
Lore is one SvelteKit adapter-node process with SQLite on local disk. It runs in three places that never share a mutable database: a developer laptop (all ingestion), a private VPS under systemd, and a public single-machine Fly app with a persistent volume.

**Auth.**
- Google OAuth is hand-written with plain fetch (ADR-018, ADR-020): authorization-code flow, a state cookie checked in the callback, then a userinfo fetch.
- Access is gated by two comma-separated env lists. ALLOWED_EMAILS decides who may use the app, and ADMIN_EMAIL decides who is admin.
- Sessions are random UUIDs in a `sessions` table with a 30-day expiry. The cookie is httpOnly, sameSite lax, and secure except on plain-http localhost.
- A single `handle` hook in hooks.server.ts runs on every request:
  - It loads the session.
  - It lets a small set of public paths through: auth routes and the offline shell, manifest, service worker and icons.
  - Otherwise it returns 401 for API calls and a redirect to login for pages.
  - It re-checks the allowlist on every request, so removing an email takes effect without invalidating the session.
- Admin checks are separate. A layout guard covers `/admin`, and a `requireAdmin` helper is called in about 24 admin API files.

**Dev-agent login.** A guarded route lets agents and browsers log in without OAuth. It needs an explicit enable flag, a token of at least 24 characters compared in constant time, a local or test env, and a localhost host and origin. Any failure returns a disabled status with a reason.

**Users.** There is no users table. Identity is the email string. Per-user data (reading progress, conversations, annotations, audiobook position, preferences, feedback votes) carries a user_email column or key. Migration 018 re-keyed progress to (book, user). Older ownerless rows were left unattributed. The offline client stamps stored positions with the signed-in email (ADR-039).

**Admin.** Pages cover books (review and lifecycle), ingestion jobs, a data inspector, QA runs, narration, a converter, feedback and users. An in-process job runner executes ingestion jobs and can be switched off with an env var. On the public deployment it is off and ingestion is expected to happen only locally.

**Deployment.**
- The Docker image is a Node 22 multi-stage build. It keeps scripts and src in the runtime image so the import CLI can run on the box. A start script creates the data directories and runs the server.
- fly.toml holds all non-secret config, including the storage roots under the volume mount. Only a small number of secrets are set out of band: the LLM key and the OAuth client id, secret and redirect URI.
- The VPS path is a systemd unit that runs a restart-with-rate-limit shell wrapper and reads an env file. It binds loopback behind a tailnet HTTPS proxy.
- Storage is resolved in one helper, storage-paths.ts, from four variables: LORE_ENV, LORE_DATA_ROOT, LORE_BOOKS_PATH and LORE_DB_PATH. Scripts and the app share it.

**Book promotion.** `book:export` writes a `.lorebook.tgz` with book files, generated artefacts and book-scoped rows. It excludes sessions, progress, conversations and jobs. Narration travels in a sibling audio tar. `book:import` runs the target's migrations, takes an online SQLite backup into a backups directory, imports in a transaction, and supports `--replace`.

**Cost safety.**
- Chat has an in-memory per-user rate limit with two windows (per minute and per hour).
- Provider quota errors map to a friendly message, and failed replies are not persisted.
- Every LLM call logs one line.
- Optional call-count cap, record/replay cassettes and a separate low-quota key for unattended runs.

## What worked well
- A single auth gate in one hook, deny-by-default, with the allowlist re-evaluated per request. Revocation is immediate and simple.
- Plain-fetch OAuth is small, auditable and has no library churn.
- The dev-agent login is defence in depth. It has many independent refusal conditions and constant-time compare, so agent QA never needs production credentials.
- One storage-path helper and a documented four-variable contract made local, VPS, Fly and tests consistent. A disposable test environment is a one-line override.
- The "never share a DB, move books as packages" rule (ADR-024, ADR-029) kept a household's data safe from developer experiments. The package format deliberately excludes user data.
- Auto-backup before every destructive import and clear operation, and import inside a rolled-back-on-failure transaction.
- Single machine plus a volume was the right call for the audience, and ADR-040 chose to keep it rather than switch databases.
- Per-user rate limiting plus a loud failure when quota is exhausted gave real cost protection with about 60 lines of code.
- Treating the committed config file as the source of truth for non-secret settings made deploys reproducible.

## What was painful or fragile
- Promotion to the public host is a manual five-step ritual. It involves a keepalive loop, because the platform auto-stops idle machines mid-upload, sftp that refuses to overwrite, and a detached import with a log. A real import was killed this way. A one-command helper was proposed but not built.
- The volume was far too small for narrated books. Capacity became a deploy-blocking concern.
- The cohort allowlist and admin identity are real personal emails committed in the deploy config. Changing users needs a redeploy, and the repo carries personal data.
- Live VPS configuration drifted from the template (a different env file location with fewer variables). Docs repeatedly warn to "check the box before trusting the template."
- Sessions are never purged. Expired rows are only ignored on read, and there is no session list, no revoke-all and no CSRF layer beyond sameSite lax.
- The email is both identity and foreign key, and it is case-folded only in places. There is no stable user id, so an email change orphans data. Legacy rows have a null owner.
- Admin authorization is by convention. Roughly 24 call sites must remember `requireAdmin`, and a new route can forget it.
- The OAuth redirect URI, ORIGIN and the provider console must be edited in three places that cannot be validated at boot. This is a common failure after a deploy.
- Rate limits are per-process memory and reset on restart. Other cost caps (max calls, trace) are opt-in env vars that are easy to leave unset.
- The import CLI runs the target's migrations, so a target behind in schema fails an import. The import also needs the full source tree and dev dependencies shipped in the runtime image.
- Admin job runner and ingestion share the web process, which is fine only because it is disabled in production.
- The accepted decision records for deployment (ADR-029, ADR-041) are thin, and the real rationale lives in runbooks.

## Invariants that must hold
1. Every route, page and asset is authenticated unless it is on an explicit short public list. Unauthenticated API calls get 401, never a redirect.
2. Authorization (allowlist and admin) is evaluated server-side on each request, not baked into the session.
3. Every per-user row is scoped by owner in every query. Book packages and exports never contain user data, sessions or secrets.
4. Dev or agent login can never be enabled in a production environment or on a non-local host, and it fails closed.
5. Secrets are never committed or logged. Non-secret config and secrets are separate, and secrets are never in the image.
6. One writer, one volume, one machine for SQLite. Scale-out requires a database decision.
7. A backup exists before any destructive or bulk write, and imports are atomic.
8. A provider outage or exhausted quota degrades visibly and cannot generate unbounded spend. Rate limits are applied before the model call.
9. Storage locations come from one resolver, so app, scripts and tests cannot disagree.
10. Mutable databases are never copied between environments. Content moves only as versioned packages.
11. Origin, redirect URI and cookie security flags agree.
12. A client-side offline store must not leak one account's positions to another on a shared device.

## Keep
- Deny-by-default hook, per-request allowlist check, httpOnly lax cookies, server-side session table.
- Plain OAuth with an allowlist and a separate admin list. It is appropriate for households and schools.
- The guarded dev-agent login pattern, including constant-time token compare.
- The four-variable storage contract with a single resolver, plus a test-environment override.
- Single container, SQLite on a mounted volume, one start script that creates directories.
- Package-based content movement with pre-write backup, transactional import and a `--replace` flag.
- Per-user chat rate limiting, friendly quota messages, per-call telemetry, hard call cap, record/replay for evals, and a separate revocable key for unattended work.
- Committed non-secret config and a short list of out-of-band secrets.
- Offline ownership stamping (ADR-039) without wiping downloads on account switch.

## Drop
- The three-environment sprawl and the VPS/tailnet-specific scripts (push, pull and the systemd installer tied to one box). A rebuild should target one container and one documented compose or run command.
- Real personal emails in committed config.
- The hand-run keepalive/sftp/detached-import promotion ritual.
- Calibre-in-image concerns and a runtime image that ships dev sources just so import works.
- The in-process admin job runner on a public deployment.
- Reliance on a third-party identity provider as the only login for a school or household on a private network.
- The Fly-specific wording in core docs. Treat hosting as a deployment note.

## Rethink
- **Identity.** Add a real users table with a stable id, an email as an attribute, a role (reader, admin) and an active flag. Manage users from the admin UI rather than env lists. This removes redeploys for cohort changes and gives clean per-user foreign keys and cascade delete.
- **Login options.** For self-hosting, offer local username and password (or magic link or passkey) with an optional OIDC provider. Do not make a cloud IdP mandatory, since many households and schools run without internet identity.
- **Admin authorization.** Use one router-level guard (path-prefix or route-group) instead of per-handler calls, with a test that fails if any admin route lacks it.
- **Sessions.** Hash tokens at rest, purge expired rows on a timer, support listing and revoking, and add CSRF protection (origin check) for mutating requests.
- **Cost safety.** Make caps default-on, not opt-in: a persisted daily budget per user and globally, stored in the DB so it survives restarts, with a clear admin view. Block rather than warn when a cap is hit.
- **Promotion.** Make import a first-class admin upload (resumable, in-app) plus a CLI, so no shell access to the host is needed. Run import in a worker that does not depend on the HTTP keepalive.
- **Backups.** Scheduled online SQLite backups with retention and a documented restore. Today backups exist only as a side effect of imports.
- **Boot validation.** Check at startup that ORIGIN, redirect URI and cookie flags agree, that the data directories are writable, and that the DB schema is current, and report problems in an admin health page.
- **Per-user data export and delete** for households and schools (privacy expectation), and child accounts or classroom groups if schools are a target.
- **Config surface.** Reduce the roughly 30 env vars to a typed config file with environment overrides and a startup summary that never prints secrets.

## Key sources consulted (file paths only)
- /home/user/lore/AGENTS.md
- /home/user/lore/docs/DATA-POLICY.md
- /home/user/lore/docs/ENVIRONMENTS.md
- /home/user/lore/docs/FLY-BETA.md
- /home/user/lore/docs/CLI-COMMANDS.md
- /home/user/lore/docs/decisions/INDEX.md
- /home/user/lore/docs/decisions/ADR-029-fly-beta-separate-storage.md
- /home/user/lore/docs/decisions/ADR-039-offline-ownership-and-write-provenance.md
- /home/user/lore/docs/specs/fly-beta-volume-and-promote.md
- /home/user/lore/src/hooks.server.ts
- /home/user/lore/src/lib/server/auth.ts
- /home/user/lore/src/lib/server/dev-auth.ts
- /home/user/lore/src/lib/server/rate-limit.ts
- /home/user/lore/src/lib/server/storage-paths.ts
- /home/user/lore/src/lib/server/admin/guard.ts
- /home/user/lore/src/routes/auth/callback/+server.ts
- /home/user/lore/src/routes/admin/+layout.server.ts
- /home/user/lore/scripts/migrations/005-auth.sql
- /home/user/lore/scripts/migrations/018-per-user-scoping.sql
- /home/user/lore/scripts/migrations/022-user-preferences.sql
- /home/user/lore/scripts/book-import.ts
- /home/user/lore/scripts/clear-book-data.ts
- /home/user/lore/Dockerfile
- /home/user/lore/docker/fly-start.sh
- /home/user/lore/fly.toml
- /home/user/lore/deploy/lore.service
- /home/user/lore/deploy/lore.env.example
- /home/user/lore/.env.example
