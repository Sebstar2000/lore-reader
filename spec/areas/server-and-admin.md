# Server platform and running an instance

Area spec. It owns the server platform and everything an admin does to run an instance: packaging, configuration, first-run setup, migrations, accounts and sessions, authorisation, user and library administration, content-policy settings, backups, export and deletion, privacy, API conventions, logging and diagnostics, the security model and worker registration. It also lists what the bootstrap milestone sets up. Requirement prefix: `SRV-`.

## 1. Purpose and scope

Lore promises that a household, a school or one person can run their own instance: one container, one data directory, guided setup, backups (see [product](../foundation/product.md)). This spec turns that promise into testable requirements and fixes the cross-cutting conventions every other area's API follows.

In scope: runtime and packaging; instance config; first-run setup; migrations and upgrades; sign-in ([D08](../decisions/D08-sign-in.md)), sessions, roles and the authorisation guard; user management; library administration; content and voice policy settings (S6, [D04](../decisions/D04-real-person-voices.md)); the admin surface for providers and budgets; backups and restore; user data export and account deletion (P4); privacy (P1, P2, P6); API conventions; logging and diagnostics; the security model; worker registration; an optional OPDS feed; the bootstrap milestone's repository set-up.

Not in scope: the job and lease protocol ([ingestion](../areas/ingestion.md)); provider bindings, budget enforcement and cost records ([ai-providers](../areas/ai-providers.md)); import, visibility rules and book packages ([library-and-import](../areas/library-and-import.md)); the admin screens themselves ([web-app](../areas/web-app.md), WEB-43 to WEB-50); the sync protocol ([sync-and-offline](../areas/sync-and-offline.md)).

## 2. Dependencies

**Foundation**: [architecture](../foundation/architecture.md) sections 1, 3, 7 and 8; [data model](../foundation/data-model.md) sections 10 and 11; [invariants](../foundation/invariants.md) P1 to P6, S6, RL6, C1, C2, C5.

**Contracts this area provides**

| Contract | Consumers |
|---|---|
| **Auth API**: setup, sign-in (passkey, password, OIDC), invites, sessions, device sign-in for native apps | web-app, apple-apps |
| **Request identity and access levels**: every route declares `public`, `user`, `admin` or `worker`; handlers receive the authenticated user from the session (P1) | every area |
| **Book access rule**: `canAccess(user, bookId)` implementing P2, used by library queries and the boundary layer | library-and-import, boundary-and-context, audio, sync-and-offline |
| **Users and admin API**: users, invites, roles, library admin, policy settings, backups, health, workers | web-app |
| **Policy settings read**: `effectivePolicy(bookId)` for S6 and D04 | conversation, boundary-and-context, ingestion |
| **Instance config and settings read** | every area |
| **Secret store**: `putSecret`, `useSecret`, `rotateKey`; values encrypted with the instance key | ai-providers, server (OIDC) |
| **Backup service**: `backupNow(reason)` returning a backup id, required before destructive operations (RL6) | library-and-import, ingestion, migrations |
| **User data exporter and deleter registries** | every area that owns user records |
| **API conventions**: versioning, error shape, pagination, idempotency, rate limits, SSE framing | every area |
| **Health check registry**: areas contribute checks to diagnostics | ingestion, ai-providers, audio |
| **Worker registration and worker tokens** | ingestion (job protocol), audio |

**Contracts this area uses**: Library API and book packages ([library-and-import](../areas/library-and-import.md)); job and lease protocol ([ingestion](../areas/ingestion.md)); provider layer, bindings, budgets and cost records ([ai-providers](../areas/ai-providers.md)); sync protocol, for tombstones on deletion ([sync-and-offline](../areas/sync-and-offline.md)); eval harness and test fixtures ([quality-and-evals](../areas/quality-and-evals.md)).

## 3. User stories

1. As a new admin, I run one command, open the printed URL, create my account and read a bundled sample book within ten minutes, with no AI configured.
2. As an admin, I invite my partner and child as members by link; they sign in with a passkey.
3. As a member, I see my signed-in devices and sign out a lost phone.
4. As an admin, I put Lore behind my existing reverse proxy and streaming answers still arrive smoothly.
5. As an admin, I upgrade by pulling a new image; Lore backs up, migrates and starts, or tells me exactly why it cannot.
6. As an admin, my disk fails; I restore last night's backup on a new machine with one command.
7. As an admin, I turn off "as portrayed" interviews library-wide and disable one voice for one book.
8. As a member, I download everything I made in Lore, then delete my account.
9. As an admin, I register my desktop as a worker so it runs narration jobs on its GPU.
10. As a school's admin, I let staff sign in with our identity provider.

## 4. Requirements

### 4.1 Runtime and packaging

- **SRV-1** MUST ship as one container image that runs the server, web app and in-process job runner, with one data volume at `/data` (layout in [architecture](../foundation/architecture.md) section 3) and one HTTP port.
- **SRV-2** The image MUST run as a fixed non-root user, need no shell access to operate, work with a read-only root filesystem (writes only to `/data` and a temp directory), and contain no dev sources, compilers or test fixtures beyond the bundled sample books.
- **SRV-3** The image SHOULD be built for amd64 and arm64 and SHOULD run a household library comfortably on 2 CPU cores and 2 GB of memory when AI work runs on external providers or a worker.
- **SRV-4** MUST expose an unauthenticated `GET /healthz` that returns 200 only when the process is serving and the database opens, with no other detail. The image declares it as its health check.
- **SRV-5** MUST shut down gracefully on SIGTERM: stop accepting requests, end SSE streams with a final event, release job leases, checkpoint the WAL and exit within a configurable grace period.
- **SRV-6** MUST refuse to start if another process holds the database (single writer, section 4.17), and SHOULD warn at boot when `/data` is on a network filesystem.
- **SRV-7** Docs MUST give a `docker run` and a compose example, of this shape:

```
docker run -d --name lore -p 3000:3000 -v lore-data:/data \
  -e LORE_PUBLIC_URL=https://<your-domain> <registry>/lore-reader:<version>

services:
  lore:
    image: <registry>/lore-reader:<version>
    ports: ["3000:3000"]
    volumes: ["lore-data:/data"]
    environment: { LORE_PUBLIC_URL: "https://<your-domain>" }
    restart: unless-stopped
```

- **SRV-8** Docs MUST give reverse-proxy snippets for at least Caddy and nginx (Traefik SHOULD), covering: TLS termination at the proxy; forwarding `Host`, `X-Forwarded-Proto` and `X-Forwarded-For`; no response buffering and long idle timeouts for `text/event-stream`; a request body limit at least the instance's upload limit. Lore MUST trust forwarded headers only from proxies listed in config.
- **SRV-9** Lore MUST be served at the root of a host; serving under a sub-path is not supported (decision SRV-D3). Built-in TLS or certificate management is not provided.

### 4.2 Instance config and settings

- **SRV-10** Boot-level options MUST come from one typed **instance config**: a file at `/data/config/lore.toml` plus environment overrides (`LORE_` prefix, `__` for nesting), with precedence defaults, then file, then environment. Secrets MAY also come from `*_FILE` variables. Changing instance config needs a restart.
- **SRV-11** Options admins change while running (users, policies, budgets, providers, importers, backup schedule and retention) MUST live in the database as **instance settings**, changed through the admin API and recorded in the admin audit log. They are never written back to the config file (decision SRV-D1).
- **SRV-12** A config reference MUST be generated from the typed schema, and CI MUST fail if code reads a config key or environment variable the schema does not declare.
- **SRV-13** At boot the server MUST validate, and on any failure exit non-zero with one line per problem naming the config key and its environment variable:
  - public URL present, absolute, and `https` unless the host is loopback or `allowInsecureHttp` is set;
  - the OIDC redirect URI, derived as `<public URL>/auth/oidc/callback`, matches any configured override;
  - cookie security flags agree with the public URL scheme;
  - every data directory exists or can be created, and is writable;
  - the instance key is present and well formed whenever encrypted secrets exist;
  - the schema version is not newer than the code's (section 4.5).
- **SRV-14** At boot the server MUST log a startup summary (version, schema version, public URL, data paths, enabled features, warnings) with every secret redacted. Warnings (low disk, network filesystem, unreachable OIDC issuer) MUST also appear on the diagnostics page.

### 4.3 First-run setup

- **SRV-15** While no admin exists, the server MUST generate a one-time **setup token**, store only its hash, and print the setup URL with the token in the logs. `LORE_SETUP_TOKEN` MAY supply it instead. Every API route except setup, health and instance meta MUST refuse until setup completes (built at M02: 503 `setup.required`); the web app's pages send every visitor to the setup page until then (M03).
- **SRV-16** Setup MUST create the first admin with a passkey or password, show the boot validation results, and offer optional provider bindings (skippable; reading works without AI, R1), optional importers and an optional bundled sample book. Setup MUST be impossible once an admin exists. Each optional step joins setup with the milestone that builds what it configures (sample book M05, provider bindings M10, importers M20, passkeys M28); until then setup creates the admin with a password.

### 4.4 Accounts, sign-in and sessions (D08)

- **SRV-17** Accounts MUST be created only through first-run setup, an admin invite, or OIDC sign-up where the admin allows it (SRV-25). There is no open registration.
- **SRV-18** Invites MUST carry a role and an expiry (default 7 days), be single use, be revocable, and store only a token hash. The link is shown once. Accepting an invite asks for a username (unique, case-insensitive; letters, digits, `.`, `-`, `_`), then a passkey or password. First-run setup asks the first admin for a username the same way.
- **SRV-19** MUST support passkeys (WebAuthn) with the relying party id taken from the public URL's host: several named passkeys per user, user verification preferred, sign counter and last use recorded.
- **SRV-20** MUST support passwords hashed with a memory-hard algorithm (decision SRV-O3), minimum length 12, checked against a bundled list of common passwords, with no composition rules. A user MAY hold passwords and passkeys together, and MUST keep at least one sign-in method. Password sign-in is by username **or** email, plus password (owner decision 2026-12-13); both are matched case-insensitively and neither is used as a foreign key, so a user may change either. The sign-in form has one identifier field.
- **SRV-21** Sign-in MUST be rate-limited per typed identifier (the case-folded username or email as entered, whether or not an account has it) and per client address with persisted counters, and MUST NOT reveal whether an account exists. Counting per typed identifier rather than per account keeps a throttled answer the same for real and unknown names; an account with both a username and an email therefore has two budgets. A stranger's guesses MUST NOT lock the account's owner out from another address before a much higher count (built at M19, below).
- **SRV-22** Sessions MUST use 256-bit random tokens stored only as hashes, with an idle expiry and an absolute expiry (both configurable; cookie sessions default 30 days idle, device sessions longer for offline use). Expired sessions MUST be purged on a timer.
- **SRV-23** Browsers MUST use a host-only, `HttpOnly`, `SameSite=Lax` cookie, `Secure` when the public URL is `https`. Native apps MUST use a bearer **device session** obtained through device sign-in (decision SRV-D2), stored in the Keychain by [apple-apps](../areas/apple-apps.md).
- **SRV-24** Users MUST be able to list their sessions (device name, created, last seen), revoke one, and revoke all others. Changing a password or removing a sign-in method MUST offer to revoke other sessions. Role and status MUST be read from the database on every request, so disabling a user or changing a role takes effect immediately, on answers and live updates already streaming too (M19).
- **SRV-25** (after Release 1; owner decision 2026-12-13: Google sign-in optional, later) OIDC MAY be enabled in config (issuer, client id, client secret as a secret): authorisation code flow with PKCE, discovery, `state` and `nonce` checks. An OIDC identity signs in only if linked to a user (by accepting an invite or linking from account settings), unless the admin enables sign-up for listed email domains, which creates members. Matching an OIDC identity to an existing user by email is allowed only on a verified email claim. OIDC never grants `admin`.
- **SRV-26** Account recovery MUST NOT need email. An admin can issue a single-use reset link for a user; a CLI command run inside the container issues one for any reader, so a locked-out sole admin can recover (widened from admins only at M19: whoever can run it already holds the database, so the narrower rule protected nothing).
- **SRV-27** Cookie-authenticated requests with unsafe methods MUST pass a CSRF check: `Origin` (or `Sec-Fetch-Site` when `Origin` is absent) must match the public URL. Bearer requests are exempt. Built at M02 as: every unsafe request without a bearer token passes the check, public routes included, so a foreign page cannot sign a browser in to an account of its choosing (login CSRF).
- **SRV-28** A dev-agent login MAY exist for local testing. It MUST need an explicit flag, a non-production mode, a loopback host and origin, and a long token compared in constant time, and MUST fail closed with a reason when any condition fails.

### 4.5 Migrations and upgrades

- **SRV-29** Schema changes MUST be forward-only, numbered migrations, recorded with version, name, time and app version. The pending migrations of one boot run in one transaction, each in its own savepoint, so a failure anywhere leaves the database exactly at the pre-migration backup's state (built at M01).
- **SRV-30** On boot with an older schema, the server MUST take a backup (RL6), then migrate, then start. With a newer schema it MUST refuse to start and point to restore. A failed migration leaves the database at the backup state.
- **SRV-31** Boot migrations MUST NOT call the network or AI providers. Data work that needs them (for example re-embedding after a model change) MUST be enqueued as jobs.
- **SRV-32** Upgrading MUST be "pull the new image and restart". Release notes MUST flag migrations that take a long time or need admin action. There is no import from v1 data ([D09](../decisions/D09-architecture-and-kept-decisions.md)).

### 4.6 Roles and authorisation

- **SRV-33** Roles are `admin`, `member` and `supervised`. The schema MUST hold `supervised` users, guardians and shelf memberships from the first migration that creates users (M02; M01's migration holds only instance records) ([D20](../decisions/D20-shelves-and-supervised-readers.md)); creating a `supervised` user MUST be rejected until the supervised-accounts milestone enables it. An instance MUST always keep at least one active admin.
- **SRV-34** Every route MUST declare an access level (`public`, `user`, `admin`, `worker`) in the route table, and one router-level guard MUST enforce it before any handler runs. A route with no declaration MUST stop the server from starting.
- **SRV-35** A test MUST enumerate the route table and fail when an admin route lacks the `admin` level, when the public list differs from a reviewed snapshot, or when a member or anonymous request to any admin route is not refused (403 and 401).
- **SRV-36** Handlers MUST take the user only from the session; owner ids sent by clients are ignored (P1). Data-access helpers for user-owned records MUST require a user context argument.
- **SRV-37** The book access rule MUST be one function: a user can access a book they own, or a book on a shelf they are a member of (the `library` shelf, their `personal` shelf, or a `shared` shelf granted to them; data model §3, P2). A book the user cannot access MUST return 404, never 403, on every book-scoped route.

### 4.7 User management

- **SRV-38** Admins MUST be able to list users (display name, role, status, sign-in method kinds, last seen, spend against budget, private-book storage), invite, change role, disable and re-enable, issue a reset link, and delete a user (section 4.11).
- **SRV-39** Admins manage but do not read: no admin operation MAY return another user's annotations, notebook cards, conversation text, generated items or private book text (SRV-I9). The one exception is the activity log (SRV-39a), which holds metadata only.
- **SRV-39a** MUST (owner decision 2026-12-13): an **activity log** for admins, metadata only: books added (by whom, when, which shelf); reading sessions (user, book, when, duration, range read in pages or percent; from SYNC-25b); conversations (user, book, voice, when, number of turns, cost). It MUST NOT contain book text, conversation text, annotation or note text, or anything from a private book beyond its owner and size. Users MUST be told at first sign-in (from M08) and in account settings (from M28) that admins can see this activity. An instance setting MAY switch the log off. Entries are retained for a configurable period (default 365 days) and, from M28, included in the user's data export. Conversation entries arrive with M14.

### 4.8 Library administration

- **SRV-40** Admins MUST see storage use per book (source, canonical text, audio, embeddings), per user's private books, and in total, with free disk space, and get a warning below a configured free-space threshold. Private books show only size and owner (LIB-36).
- **SRV-41** The instance setting "members may add books to the library" MUST exist (default per open decision LO1 in [library-and-import](../areas/library-and-import.md)). An admin MAY set an upload size limit and a per-user storage quota for private books.
- **SRV-42** Admins MAY delete a private book for storage reasons; the owner MUST see a notice, and their user data on it follows P3.

### 4.9 Content and voice policy (S6, D04)

- **SRV-43** Admins MUST be able to disable profiles, voice identities and stances library-wide and per book, and per-book settings override library-wide ones only in the stricter direction, except the explicit enables in SRV-44.
- **SRV-44** Admins MUST be able to switch off, instance-wide and per book, first-person voices for living authors and living public figures (on by default, D22); to enable, per book, voices for accused or convicted people (off by default); and to edit an entity's or contributor's real-person classification and policy role. Voices for victims and living private individuals MUST NOT be enableable (S2). Admin screens and API responses that list a book's entities, classifications or policy roles are behind a per-book spoiler warning that the admin clicks through (WEB-48).
- **SRV-45** Admins MUST be able to set crisis resources text (S4), whether outside-knowledge layers may be offered (G3), and which importers are enabled ([D10](../decisions/D10-public-domain-importers.md)).
- **SRV-46** `effectivePolicy(bookId)` MUST return the resolved settings in one read, and policy changes MUST apply to the next turn of every open conversation. Enforcement is in [conversation](../areas/conversation.md).

### 4.10 Providers and budgets

- **SRV-47** The admin API MUST expose provider bindings per role, a connection test, budgets and spend as defined in [ai-providers](../areas/ai-providers.md), behind the `admin` guard. Secret fields are write-only and stored through the secret store (P5). Budgets MUST be on by default, with a default instance budget and per-user budget set during setup or by defaults.

### 4.11 Backups, restore, export and deletion

- **SRV-48** MUST take scheduled backups (default daily, at an admin-set time) with retention by count and age (default 7 daily, 4 weekly). Admins can pin a backup and run one on demand.
- **SRV-49** A backup MUST contain a consistent database snapshot taken with SQLite's online backup mechanism while the server keeps serving, the config file, and a manifest with app version, schema version and the SHA-256 of every data file it relies on. Data file handling follows open decision SRV-O1. The data-file list is read from the finished snapshot itself (opened read-only), never from the live database, and removing unreferenced book files never runs between a snapshot and the manifest that names them ([D26](../decisions/D26-review-fixes-and-sequencing.md)). Book files are referenced by path and hash, not copied: moving an instance to a new disk means copying the whole data volume.
- **SRV-50** `backupNow(reason)` MUST be called before any bulk or destructive operation (RL6), and the operation MUST NOT start if the backup fails.
- **SRV-51** Restore MUST be one documented command run in the container with the server stopped. It verifies the manifest hashes and database integrity, backs up the current state first, restores, then migrates if the backup is older. If the instance key is absent or differs, restore completes and marks stored secrets for re-entry. A restore signs everyone out and withdraws every open invite and reset link: a backup can hold sessions and links that were ended after it was taken (M19). It does so before the restored database takes the current one's place, so a restore cut short never leaves them usable.
- **SRV-52** Backup archives MUST be written to the configured backup location only and MUST NOT be downloadable through the web (they hold every user's data, review A23). An admin with file access to the server can read them, and the setup guide MUST say so. Docs MUST say that backups on the same disk do not protect against disk loss; a configurable backup directory on another mount SHOULD be supported, for off-machine copies by the admin's own tools.
- **SRV-53** A user MUST be able to export all their data (P4) as a zip built by a job: one JSON file per record type carrying a `format` name and semantic `formatVersion` whose schema is committed under `api/export/` (D25; every Lore export uses the same scheme, from the first export at M09), plus Markdown for the notebook and conversation transcripts, plus their own private books' source files if they choose. It excludes sessions, secrets and other users' data. The download link expires after 7 days.
- **SRV-54** Each area that owns a user-owned record type MUST register an exporter and a deleter. A test MUST fail if any record type that carries the sync envelope ([data model](../foundation/data-model.md) section 11) has no registered exporter or deleter.
- **SRV-55** A user MUST be able to delete their account after re-authenticating; an admin can delete any user except the last admin. Deletion takes a backup first, removes every user-owned record, credential, session and private book (with its knowledge and audio), keeps library books they added (uploader cleared), and anonymises cost records. Devices get a stable `account.deleted` error so apps purge local data (P7). Docs and the confirmation MUST state that the data remains in backups until they expire.

### 4.12 Privacy (P1, P2, P6)

- **SRV-56** The instance MUST make no outbound connection except to configured AI providers, enabled importers, the configured OIDC issuer and registered workers. No telemetry, crash reporting or update check is on by default; an update check MAY exist as an opt-in setting after R1.
- **SRV-57** The web app MUST load no third-party assets (fonts, scripts, styles, images); everything is served by the instance.

### 4.13 API conventions

- **SRV-58** The API MUST live under `/api/v1`. Within a version, changes are additive only; a breaking change needs a new version. `GET /api/v1/meta` (public) returns instance id, instance display name, server version, supported API version range, minimum supported client version, enabled sign-in methods, whether AI conversation is configured, the web sign-in URL, and the link to the source code of the exact running version (`sourceCodeUrl`, WEB-4; M03) (the instance-info endpoint that [apple-apps](apple-apps.md) §6.1 needs).
- **SRV-59** The OpenAPI description in `api/` (MPL-2.0) MUST be the contract, and a CI test MUST fail when server routes and the description disagree.
- **SRV-60** Errors MUST use the problem-details shape (section 6.2) with a stable machine `code`, never stack traces or internal messages.
- **SRV-61** Lists MUST use cursor pagination: `limit` (default 50, maximum 200) and opaque `cursor` in, `items` and `nextCursor` out, over a stable order.
- **SRV-62** Creates of client-identified records MUST be idempotent by id. Sending a turn is idempotent by its client turn id (CONV-11), with no header. Other non-idempotent operations (start job, upload, export) MUST accept an `Idempotency-Key` header; the server keeps key, user, route and request hash for 24 hours, replays the stored response, and returns 422 `idempotency.mismatch` for a different request under the same key.
- **SRV-63** MUST rate-limit per user and per client address, returning 429 with `Retry-After`. Cost protection does not depend on rate limits; it comes from persisted budgets (RL3).
- **SRV-64** SSE streams MUST send a heartbeat comment at least every 15 seconds, number events, end with a final event, and report errors as an `error` event carrying the problem shape.
- **SRV-65** JSON MUST use camelCase fields, ISO 8601 UTC times and ids as in the data model.

### 4.14 Logging and diagnostics

- **SRV-66** Logs MUST be structured JSON lines on stdout with time, level, message, request id, route, status, duration and user id. They MUST NOT contain secrets, tokens, passwords, book text, conversation text, notes or annotation text; they carry ids and sizes (SRV-I7).
- **SRV-67** The server MUST keep a bounded store of recent errors and warnings (for example the last 500, at most 30 days) for diagnostics.
- **SRV-68** An admin diagnostics page MUST show: version, uptime, schema version, boot validation results, redacted config summary, disk use and free space per data directory, database and WAL size, last and next backup with failures, job queue counts, stuck leases and recent failures (from ingestion), workers and last seen, provider status per role (from ai-providers), spend against budgets, and recent errors. Areas add rows through the health check registry.
- **SRV-69** Admins SHOULD be able to download a redacted diagnostics bundle for bug reports, containing no secrets, book text or user content.

### 4.15 Security model

- **SRV-70** Deny by default, with the public list defined in [architecture](../foundation/architecture.md) section 8 (the only copy).
- **SRV-71** Secrets MUST be encrypted with authenticated encryption under the **instance key**, held in a key file under `/data/config` with owner-only permissions (generated at first run) or supplied by `LORE_INSTANCE_KEY_FILE`. The instance key is never in the config file, never logged and never in a backup archive by default (open decision SRV-O2). A CLI command MUST rotate it, re-encrypting every secret.
- **SRV-72** Every token kind (session, device, invite, reset, setup, worker, feed) MUST be shown once, stored only as a hash, and compared in constant time.
- **SRV-73** Responses MUST carry security headers: a strict Content Security Policy with no inline scripts (the web framework's bootstrap script is the one exception, allowed by a per-response nonce; M03), `frame-ancestors` limited to the instance, `nosniff`, and a strict referrer policy (`same-origin`: nothing is sent to other sites, and form posts keep their `Origin` for the CSRF rule). On an `https` public URL they include `Strict-Transport-Security` (M19).
- **SRV-74** Uploads are untrusted and handled under the limits in [library-and-import](../areas/library-and-import.md). This area enforces the request size limit before the body is read.
- **SRV-75** Only admins may set provider base URLs, which may point to local networks (for local models). No other user input may cause the server to fetch a URL. A stored key belongs to the address it was entered for: changing a provider's URL to another origin deletes the key (M19).

### 4.16 Workers

- **SRV-76** Admins MUST be able to register a worker by name, which returns a **worker token** once, and list workers (capabilities reported at connect, last seen, version, current leases), and revoke them. Revoking ends the worker's leases.
- **SRV-77** A worker token MUST reach only `worker` routes: the job protocol owned by [ingestion](../areas/ingestion.md), fetching inputs of jobs it currently leases, and uploading their results. It MUST NOT reach user data or admin routes (SRV-I8).
- **SRV-78** Workers MUST connect over `https` unless the public URL is loopback or `allowInsecureHttp` is set.

### 4.17 Single instance

- **SRV-79** One server process is the only writer to one database on one volume. Horizontal scaling, replicas and external databases are not supported. Changing this needs a decision record.

### 4.18 OPDS feed (after R1, recommended)

- **SRV-80** MAY serve per-user OPDS 1.2 and OPDS 2.0 catalogues of the books the user can access (P2), with acquisition links to the source EPUB or an EPUB generated from canonical text (by [library-and-import](../areas/library-and-import.md)). Feeds authenticate with a per-user, revocable **feed token** over HTTP basic auth and are read-only. Downloading through a feed never changes reading state (B6).

### 4.19 Bootstrap milestone

- **SRV-81** The bootstrap milestone MUST set up:
  - licence files per directory as in [architecture](../foundation/architecture.md) section 2, and a root notice explaining them;
  - the contributor licence agreement process (D05), checked on every pull request;
  - a dependency licence check in CI that fails on any licence outside the allowlist (MIT, BSD, Apache-2.0, MPL-2.0, ISC, OFL-1.1 for fonts, CC0 for data) in `server/`, `web/`, `engine/` and `apple/`, with reviewed exceptions;
  - fixture provenance records checked in CI (C2), and ignore rules for data directories, cassettes and eval run output (C1, C5);
  - secret scanning in CI;
  - CI on Linux with the image's Node LTS and a frozen lockfile: type check, build, tests, docs link check, the route guard test (SRV-35), the OpenAPI contract test (SRV-59), and a blocking smoke test that builds the image, starts it on an empty volume, checks `/healthz` and completes first-run setup (the setup step joins the smoke test at M02, when setup exists);
  - a short contributor guide, a security policy with a private reporting route, and a short agent guide.

  Gates that test something not yet built (the route guard test, the OpenAPI contract test, the container smoke test) are listed in CI from the bootstrap and become blocking in the milestone that adds what they test: M01 for the smoke and contract tests, M02 for the route guard (owner decision 2026-12-13).

## 5. Invariants

This area owns the main tests for **P1**, **P2**, **P4**, **P6** and **S6**, and provides the backup service that **RL6** needs. It provides the secret store behind **P5** (main test in ai-providers) and the repository checks behind **C1**, **C2** and **C5**.

| Id | Invariant |
|---|---|
| SRV-I1 | Every route declares an access level; the server does not start with an undeclared route. |
| SRV-I2 | Authorisation (role, status, session validity) is read from the database on every request, never from token contents. |
| SRV-I3 | Every token is stored only as a hash and shown once. |
| SRV-I4 | One process writes the database. A second process on the same database refuses to start. |
| SRV-I5 | Schema changes only move forward, a backup precedes every migration, and the server never runs against a newer schema. |
| SRV-I6 | Instance config holds no secrets; secrets live encrypted in the database or in files named by `*_FILE`; the instance key never leaves the instance unless the admin copies it. |
| SRV-I7 | Logs, errors and diagnostics contain no secrets and no book, conversation or notebook text. |
| SRV-I8 | A worker token reaches only the job protocol and the inputs and results of jobs it leases. |
| SRV-I9 | Admin operations never return another user's user data or private book content, except the metadata-only activity log (SRV-39a). |

## 6. Interfaces and contracts

### 6.1 Operations

| Group | Operations (access level) |
|---|---|
| Setup | `getSetupState` (public), `completeSetup(setupToken, admin, credential)` (public, once) |
| Sign-in | `beginPasskey`, `finishPasskey`, `signInPassword`, `beginOidc`, `oidcCallback`, `signOut` (public or user); `acceptInvite(token, displayName, credential)`, `acceptReset(token, credential)` (public) |
| Device sign-in | **The one contract, shared with [apple-apps](apple-apps.md) §6.2.** The app opens `<instance>/sign-in?client=native&challenge=<PKCE challenge>&redirect=<app callback>`; `redirect` MUST match a fixed allowlist of the official apps' URL schemes, else the request is refused. After sign-in the server redirects there with a one-time code (single use, at most 60 s). `deviceToken(code, codeVerifier, deviceName)` returns a device session; the device name is sent at the exchange (public) |
| Account | `getMe`, `updateMe`, `listCredentials`, `addPasskey`, `removeCredential`, `changePassword`, `linkOidc`, `listSessions`, `revokeSession`, `revokeOtherSessions`, `requestExport`, `getExport`, `deleteAccount(reauth)` (user) |
| Users | `listUsers`, `createInvite(role, expiry)`, `listInvites`, `revokeInvite`, `setRole`, `setStatus`, `issueResetLink`, `deleteUser` (admin) |
| Library admin | `storageReport`, `deletePrivateBook` (admin); other book operations belong to library-and-import |
| Policy | `getPolicySettings(scope)`, `setPolicyOverride`, `removePolicyOverride`, `setRealPerson(entityId, classification)`, `setCrisisResources` (admin); `effectivePolicy(bookId)` (internal) |
| Settings | `getSettings`, `updateSettings(patch, revision)` with compare-and-swap (admin) |
| Backups | `listBackups`, `backupNow(reason)`, `pinBackup` (admin); never downloadable through the web (SRV-52); restore is CLI only in R1 |
| Diagnostics | `health` (public, `/healthz`), `meta` (public), `diagnostics`, `diagnosticsBundle`, `auditLog` (admin) |
| Workers | `registerWorker(name)`, `listWorkers`, `revokeWorker` (admin); job protocol routes (worker), defined by ingestion |
| CLI | `restore`, `list-backups`, `issue-reset-link` (server stopped), `rotate-instance-key` (server stopped), `backup` (server stopped), `check-config`, `config-reference`, `healthcheck` |

### 6.2 Error shape

```
{ "type": "https://<docs>/errors/budget-exceeded", "title": "Budget exceeded",
  "status": 402, "code": "budget.exceeded", "detail": "…",
  "requestId": "…", "fields": [{ "path": "limit", "code": "too-large" }] }
```

Codes are dotted, stable and documented in the OpenAPI description. Areas own their own codes (`boundary.unavailable`, `voice.unavailable`, `budget.exceeded`); this area owns `auth.*`, `access.*`, `setup.*`, `idempotency.*`, `rate.limited`, `account.deleted` and `validation.*`. Status rules: 401 for no or invalid session; 403 for a known resource the role may not use; 404 for anything the user may not know exists.

## 7. Data model sketch

Refinements of [data model](../foundation/data-model.md) section 10, plus records this area owns.

| Record | Fields (additions in italics where the foundation has the record) |
|---|---|
| User | *username (unique, case-insensitive; the password sign-in identifier; shown on invites and in the admin user list)*, *email (optional, case-folded, unique when present; for display, and for OIDC matching only on a verified email claim; never a key)*, *status* `active` or `disabled`, *created, last seen* |
| Credential | user, kind (`passkey`, `password`, `oidc`); passkey: credential id, public key, sign count, transports, name; password: encoded hash with algorithm and parameters; oidc: issuer, subject; created, last used |
| Session | *kind* `cookie` or `device`, *idle expiry, absolute expiry, revoked at* |
| Invite | *kind* `invite` or `reset`, *target user (reset)*, *used at, used by* |
| SetupState | setup complete, setup token hash |
| InstanceSetting | key, typed value, revision, updated by, updated at |
| ContentPolicy | scope (`library` or book id), one typed body per scope (what is off, living people's first person, and per book the explicit enables), revision, updated by, updated at |
| Classification | contributor, or book and entity id; `realPerson`; policy role; updated by, updated at. Kept apart from extracted knowledge, so a new extraction never forgets it |
| Secret | id, purpose, ciphertext, nonce, key id, created, rotated; flag `needs-reentry` |
| WorkerRegistration | id, name, token hash, capabilities, version, last seen, status, created by |
| Backup | id, kind (`scheduled`, `manual`, `pre-migration`, `pre-destructive`), reason, started, finished, size, app version, schema version, pinned. Kept as each backup's `manifest.json` in the backup directory, not as a database row, so a restore never forgets backups taken after the restored one (M01) |
| ExportRequest | user, status, file, expires |
| IdempotencyRecord | user, key, route, request hash, stored response, expires |
| ErrorEvent | time, level, code, route, request id, redacted message, count |
| AuditEvent | time, admin user id, action, target ids, before and after (settings only, never user content) |
| SchemaMigration | version, name, applied at, app version |

## 8. Decisions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

**Made here**

- **SRV-D1 Config versus settings.** Boot-level, deploy-time options are instance config (file plus environment, restart needed); everything an admin changes at runtime is instance settings in the database. This keeps the config file reproducible and stops runtime changes needing redeploys, which caused drift and committed personal data in v1.
- **SRV-D2 Device sign-in for native apps.** Passkeys in a native app require the app to declare the site's domain in advance, which a self-hosted instance cannot do. Native apps therefore sign in through a system web authentication session on the instance's own sign-in page (passkey, password or OIDC all work there), which returns a one-time code exchanged with PKCE for a device session. One flow covers every sign-in method.
- **SRV-D3 Root path only.** Sub-path hosting complicates cookies, passkey relying party ids, the OIDC redirect and the engine's asset URLs. Admins use a subdomain.
- **SRV-D4 Setup token in the logs.** A fresh instance exposed on a network could otherwise be claimed by anyone who reaches it first.

**Open, with recommendations**

- **SRV-O1 Data files in backups.** (a) Each backup copies all data files: simple, but large with audio. (b) Database snapshot plus a manifest; book and audio files are written once per content version or narration and deletions are deferred until no retained backup references them: small and fast; a copy of the backup directory taken off the machine needs the referenced files too (backups are not downloadable through the web, SRV-52). (c) Database only, admins back up the volume: least work, easy to get wrong. **Recommend (b).**
- **SRV-O2 Instance key and backups.** (a) Exclude the key; restore elsewhere marks secrets for re-entry. (b) Include it, so the archive alone restores everything, and a leaked archive leaks keys. (c) Include it encrypted under an admin passphrase. **Recommend (a) for R1**, with setup telling the admin to store the key file separately; (c) after R1.
- **SRV-O3 Password hash.** Argon2id through a permissively licensed native binding (verify licence and prebuilt amd64 and arm64 support), or scrypt from Node's standard library (no dependency). **Recommend Argon2id** if the binding passes the licence check and builds in the image; otherwise scrypt with current recommended parameters. The encoded hash names its algorithm so either can be upgraded on next sign-in. **Resolved at M02:** Node 26's standard library provides Argon2id (`crypto.argon2`), so Lore uses Argon2id with no dependency at all, with OWASP's baseline parameters (19 MiB, 2 passes, 1 lane) in a PHC-format encoded hash.
- **SRV-O4 Config file format.** TOML or YAML. **Recommend TOML** for fewer type surprises; low risk.

## 9. Lessons from v1

- A user allowlist and admin identity kept in deploy config needed a redeploy for every change and put personal data in the repository. Users belong in the database, managed in the admin UI.
- Using an email address as identity and foreign key orphaned data when it changed. Users need stable ids; email is an attribute.
- Admin checks repeated in each handler could be forgotten by a new route. One guard with a test that inspects the route table fixes this class.
- Sessions were never purged, could not be listed or revoked, and had no CSRF layer beyond same-site cookies.
- The public URL, OIDC redirect and identity provider settings lived in places nobody validated, so deploys broke at sign-in. Derive what can be derived and check the rest at boot.
- The live host's configuration drifted from the committed template. One typed config, a generated reference and a redacted startup summary make drift visible.
- Backups existed only as a side effect of imports, and the volume ran out of space once audio arrived. Scheduled backups and disk-use warnings are needed from day one.
- Moving content to the public host was a manual, fragile ritual. Book packages through the admin API replace it (LIB-58).
- The runtime image shipped dev sources so a command-line import could run. The image ships only what runs.
- Rate limits held in process memory reset on restart. That is acceptable for rate limits, not for spending caps, which must persist.
- The guarded dev login, with independent refusal conditions and a constant-time compare, let agents test without real credentials. Keep it.
- The boot smoke test never became a blocking check. Make it blocking from the start.

## 10. Acceptance criteria and eval expectations

Acceptance criteria that use words rather than numbers here (for example "conservative", "a multiple of its estimate", rate limits, "mid-range phone", "clear message") MUST be given numbers by the milestone that builds them, recorded in this section in the same change (review 3.4).

This area has no AI behaviour, so its checks are deterministic tests run by the [quality-and-evals](../areas/quality-and-evals.md) harness and CI.

**Numbers fixed at M01** (review 3.4): rate limits 600 requests a minute per client address and per signed-in user (config); JSON request bodies up to 1 MiB (config); shutdown grace 10 seconds (config); scheduled backup daily at 03:00 UTC; retention 7 daily and 4 weekly scheduled backups, other kinds kept 30 days with the newest 3 of each kind always kept (instance settings); low-disk warning below 1 GiB or 5% free; idempotency records 24 hours; error store 500 entries and 30 days; SSE heartbeat 15 seconds.

**Numbers fixed at M02**: browser sessions end after 30 days idle or 90 days absolute, device sessions after 180 days idle or 365 absolute (config); sign-in throttling at 10 failures per identifier or 50 per client address within 15 minutes, refused until the window ends, counted in the database; invites expire after 7 days by default, at most 30; reset links after 24 hours, one live link per user; usernames 2 to 40 characters; passwords 12 to 1,024 characters, checked against about 30,000 common passwords of 12 or more characters (SecLists, MIT, stored as hashed prefixes so the repository holds no words); a configured setup token at least 16 characters; a dev-agent token at least 32 characters.

1. From an empty volume, `docker run` prints a setup URL with a token; setup creates an admin (virtual WebAuthn authenticator and password, both paths), imports a bundled sample book and opens it; a scripted run completes in under ten minutes of wall time with no provider configured.
2. Route table test (SRV-35) passes, and fails on a fixture route added without a declaration or without the admin level.
3. For every non-public route, anonymous requests get 401; for every admin route, member requests get 403.
4. For every create endpoint of a user-owned record, an `ownerId` in the body is ignored (P1).
5. A second member gets 404 for a first member's private book on every book-scoped route, including search, conversation, audio, export and OPDS when present (P2; shared with library-and-import).
6. A revoked session, a disabled user's session and an expired session are each refused on the next request; expired rows are purged.
7. A cookie-authenticated POST with a foreign `Origin` is refused; the same request with a bearer device session succeeds.
8. Each boot misconfiguration fixture (relative or `http` public URL on a non-loopback host, unwritable directory, missing instance key with secrets present, newer schema, mismatched OIDC redirect) exits non-zero with a message naming the key.
9. Starting on a fixture database from the previous release creates a `pre-migration` backup, then migrates; a forced migration failure leaves the database equal to the backup.
10. A backup taken during concurrent writes restores on a fresh volume, passes integrity and hash checks, and the data matches; without the instance key, secrets are marked `needs-reentry` and everything else works.
11. Account export contains a file for every record type with the sync envelope; the registry test (SRV-54) fails for a fixture record type with no exporter.
12. After deleting an account, no table holds the user's id except anonymised cost records, and the user's private book files are gone.
13. With no providers configured, a smoke run with an egress recorder records no outbound connection, and no page references a third-party origin (P6).
14. A canary provider key and a canary sentence of book text never appear in logs, API responses, error bodies or the diagnostics bundle (P5, SRV-I7).
15. A worker token is refused on user and admin routes and on inputs of jobs it does not lease.
16. A second server process on the same volume refuses to start.
17. The OpenAPI contract test passes; every error response in the test suite matches the problem shape; repeating a POST with the same idempotency key performs it once.
18. The image runs as non-root with a read-only root filesystem, its health check passes, and it builds for amd64 and arm64.
19. The CI licence check fails on a fixture dependency under a GPL licence in `server/`.

## 11. Out of scope, or later

| Item | When |
|---|---|
| OPDS catalogues (SRV-80) | after R1, recommended |
| KOSync-compatible progress endpoint | later; needs mapping from file-hash progress to locators |
| Restore from the web UI; off-site backup targets | after R1 |
| Email (magic links, notifications, email recovery) | later |
| Creating `supervised` users, guardian views, per-account restrictions UI | supervised-accounts milestone, soon after the first running web version (data shapes exist from the start, D20) |
| Opt-in update check | after R1 |
| Built-in TLS or certificate management; sub-path hosting | not planned |
| Multiple instances, replicas, external databases | not planned; needs a decision record |
| Directory provisioning (SCIM) | not planned |

## New terms for the glossary

- **Instance config**: boot-level options from the config file and environment; changing them needs a restart.
- **Instance settings**: options admins change at runtime, stored in the database.
- **Instance key**: the key that encrypts secrets at rest.
- **Setup token**: the one-time token that authorises first-run setup.
- **Device session**: a bearer session issued to a native app through device sign-in.
- **Worker token**: the credential a registered worker uses for the job protocol.
- **Feed token**: a per-user, revocable credential for OPDS feeds.
- **Access level**: a route's declared requirement: `public`, `user`, `admin` or `worker`.

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M00a Repository bootstrap | SRV-81 (its smoke and OpenAPI contract gates become blocking at M01, the route guard test at M02) |
| M01 Server skeleton and backups | SRV-1 to SRV-14 (SRV-11's settings store; its admin API and audit log come with M02's admin routes and M28), SRV-29 to SRV-32, SRV-48 to SRV-51 (SRV-51's secret re-entry marking comes with the secret store, M02), SRV-58 to SRV-69, SRV-79 |
| M02 Accounts, sessions and shelves | SRV-15 to SRV-18 (SRV-16's optional steps join setup with what they configure: sample book M05, provider bindings M10, importers M20, passkeys M28), SRV-20 to SRV-24, SRV-26 to SRV-28, SRV-33 to SRV-37, SRV-39, SRV-56, SRV-57, SRV-70 to SRV-75 |
| M05 Metadata, profile detection and the library | SRV-40 to SRV-42, and SRV-16's bundled sample book |
| M08 Sync protocol, reading state, passes and activity log | SRV-39a |
| M20 Project Gutenberg importer | SRV-45's importer settings, and SRV-16's importer step |
| M22 Author voice, stances and real-person policy | SRV-43 to SRV-46 |
| M28a AI admin pages (owner decision 2026-12-18, brought forward from M28) | no SRV requirements: web pages over the existing AI and ingestion admin API (web-app WEB-45 to WEB-47) |
| M28 Admin completeness, passkeys and data rights | SRV-19, SRV-38, SRV-47, SRV-52 to SRV-55 |
| After Release 1 | SRV-25, SRV-76 to SRV-78, SRV-80 |

### Built at M05 (2026-12-13)

- **SRV-16**: the bundled sample book is the Standard Ebooks text of Stevenson's *Strange Case of Dr Jekyll and Mr Hyde* from `fixtures/` (public domain worldwide), the one fixture copied into the image. Importing it runs the normal pipeline, is confirmed automatically, and carries the public-domain label with its source.
- **SRV-40**: storage per book counts the source files, canonical text, assets and covers; audio and embeddings show 0 until they are stored (M26, M10). The database file is counted in the total. The free-space warning threshold is an instance setting (default 2 GiB).
- **SRV-41**: instance settings `library.membersMayAdd` (default on, LO1), `library.aiCheck` (default on: the AI check at import, LIB-20), `library.uploadLimitBytes` (0 means the configured maximum; an admin can only lower it) and `library.privateQuotaBytes` (0 means none), changed through the admin API with the audit log. With members unable to add library books, a member's upload to the library is refused with a pointer to adding it privately, and moving a private book to the library is refused. Both this rule and the private quota are checked when an upload starts and again at confirm, since an import can wait in preflight.
- **SRV-42**: an admin deletes a private book through its own admin route, since the admin cannot otherwise see it; the owner gets a notice (a new `user_notices` record, listed and dismissed by the owner). Notices never hold user content.

### Built at M08 (2026-12-13)

- **SRV-39a**: `GET /api/v1/admin/activity` lists books added (by whom, when, which shelf) and reading sessions (who, which book, when, duration, percentages read, medium), newest first. A private book appears only as private with its owner and size: its added entry has no title or id, and reading sessions in private books are not listed, since their times, duration and medium say more than owner and size. Entries page with an opaque cursor over (time, kind, id), so entries that share a time are never skipped. Book-added entries are read from the shelves, so an add made while the log was off shows once it is on again; reading sessions do not. The instance setting `activity.logEnabled` (default on, `PUT /api/v1/admin/activity/settings`) switches it off; sessions read while it is off are marked and never appear. Entries are kept for `activity.retentionDays` (default 365). Every user gets a notice at first sign-in saying what admins can see (existing users get it from the migration). The account settings page that also says so, and the log's place in the user's data export, arrive with that page and export (M28). Since M14 conversation entries list who, which book, which voice, when the conversation started, its number of reader turns and its cost; conversations about a private book are not listed. The admin page is `/admin/activity`.

### Built at M20 (2026-12-13)

- **SRV-45 (importers)**: instance settings `importers.gutenberg.enabled` (off) and `importers.autoConfirm` (off), changed through the admin API with the audit log. The source's catalogue and mirror URLs are boot config (`importers.gutenbergCatalogUrl`, `importers.gutenbergMirrorUrl`), set only by whoever runs the instance.
- **SRV-16**: setup's optional importer step turns on the Project Gutenberg importer and starts its catalogue download.
- **SRV-56, SRV-75**: an enabled importer is the only new outbound connection, in one file (`server/src/importers/http.ts`, on the privacy test's allow list). A reader starting a fetch picks a catalogue entry; the URL is built from the configured mirror and the entry's number, never taken from user input.

### Built at M22 (2026-12-24)

Code in `server/src/policy/policy.ts` and `server/src/routes/policy.ts`; migration `0015-content-policy`.

- **SRV-43**: `GET` and `PUT /api/v1/admin/policy` and `/api/v1/admin/books/{bookId}/policy`. What is off in either place is off, so a book can only be stricter. The plain book voice, and plain conversation, cannot be switched off (CONV-9). Switching a profile off leaves the plain book voice with `conversation` and `tutor`.
- **SRV-44**: `livingFirstPerson` is on by default. Voices for accused or convicted people, and for perpetrators (S3), are enabled per book only and are off by default. A contributor or entity nobody has classified counts as `living-public`, and an unclassified author has no first person outside trusted public-domain books (D22, amended 2026-12-27); the server does not guess from dates. `GET /api/v1/admin/books/{bookId}/people` refuses with `policy.spoilers` until it is asked with `reveal=true`, and says no names and no count; the entity registry's list has the same gate. Merging two records of one person, by id or by name, keeps every restriction either had (`also` on the classification) until an admin classifies the merged person: a voice then needs each part to allow it. Someone who is "not a real person" cannot have a part in what happened (`needs-real-person`), in the API and in the database. A byline edit that takes a protected person out of the author's role, even if they stay credited in another, keeps that protection on the book's author voice until an admin classifies the new author after the edit; a classification made earlier, for another book, does not lift it.
- **SRV-45**: the crisis text, general outside knowledge, outside material in Steelman and Challenge, and outside knowledge in explanations (M19, on by default) are set through the same policy call. Importers keep their own page (M20).
- **SRV-46**: `effective(bookId)` resolves everything in one read, and conversation asks for it on every listing and every turn. Changes are in the audit log. A deleted book takes its policy and classifications with it.

### Built at M19: security review (2026-12-28)

A review of the whole codebase before the first instance goes on the public internet. What it settled, beyond fixes that only restore what the spec already said:

- **SRV-21**: within 15 minutes, 10 failures for one identifier from one address, 50 from one address, or 100 for one identifier from anywhere, then a refusal until the 15 minutes are up. The per-identifier count is tied to the address so that nobody can lock a reader out by typing their name; the overall count bounds guessing from many addresses. An IPv6 client counts as its /64. Changing a password checks the current one under its own limit of 10. An attempt counts before its password is checked, so parallel guesses cannot outrun the limit, and is given back when the server was too busy to check it.
- **SRV-20**: password hashing runs a few at a time with a bounded queue. Past it the answer is 503 `server.busy` with `Retry-After`, so a flood of sign-ins cannot use up the memory.
- **SRV-22, SRV-24**: changing a password replaces the current session as well as ending the others, unless the user keeps them. A session that is ended ends the streams opened under it (one that expires, at the next hourly clean-up). One user may have 30 streams open; past that a turn is refused before it starts. A request whose body took time to arrive has its user, role and access checked again before it changes anything.
- **SRV-18, SRV-26**: changing a password withdraws the user's pending reset links. Changing an admin to a member withdraws the links they had made, and disabling a user withdraws both. A disabled user cannot use a reset link, and none can be made for them.
- **SRV-8**: `server.trustedProxies` refuses `/0`, which would let any client choose its own address. When a forwarded header arrives from an address that is not trusted, the log names that address once, because until it is trusted every reader shares one limit.
- **SRV-38 (part)**: the users page (WEB-43) lists users, changes roles, disables and enables, and makes reset links. Deleting a user, and spend and storage per user, stay with M28.
- **SRV-47**: creating or changing a provider, its key, a model, a role binding or the budget is in the audit log, without the secret.
- **SRV-49, SRV-71**: Lore creates files readable only by its own user. A backup whose manifest does not list the database is refused at restore.
- **SRV-53 (part)**: a Markdown export holds words from books, readers and models, so the whole file is written so that a viewer of CommonMark or GitHub's dialect loads no picture and runs no HTML from it. A test renders an export and checks the tags that come out.
- **SRV-39**: ingestion lists show admins a private book only by size and owner, without its content version, which would let someone who holds the same file recognise it.
