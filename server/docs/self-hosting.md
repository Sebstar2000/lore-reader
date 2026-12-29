# Running a Lore Reader instance

Lore Reader runs as one container with one data volume at `/data` and one HTTP port (3000). It needs no other database, queue or service. This guide covers starting it, putting it behind a reverse proxy, upgrades, backups and restore. Every config option is in the [configuration reference](configuration.md).

Lore is still being built. This version serves setup, accounts and invites, the library and importing, the reader (notes, highlights, progress sync and read-aloud), book search and backups. Conversation with books arrives in a later version.

## Start it

```
docker run -d --name lore -p 127.0.0.1:3000:3000 -v lore-data:/data \
  -e LORE_PUBLIC_URL=https://<your-domain> <registry>/lore-reader:<version>
```

Or with Compose:

```
services:
  lore:
    image: <registry>/lore-reader:<version>
    ports: ["127.0.0.1:3000:3000"]
    volumes: ["lore-data:/data"]
    environment: { LORE_PUBLIC_URL: "https://<your-domain>" }
    restart: unless-stopped
```

To build the image yourself from a checkout: `docker build -t lore-reader .`

`LORE_PUBLIC_URL` is the address readers type into their browser. It must be `https`, except on `localhost` (or with `LORE_ALLOW_INSECURE_HTTP=true` on a trusted home network). Lore must be served at the root of a host: use a subdomain such as `lore.example.org`, not a path such as `example.org/lore`. Lore does not manage TLS certificates; your reverse proxy does.

The container runs as a non-root user and can run with a read-only root filesystem: add `--read-only --tmpfs /tmp`. It declares its own health check, which calls `GET /healthz`.

At start, Lore checks its config and exits with one line per problem, naming the option and its environment variable. Run `docker run --rm -v lore-data:/data -e LORE_PUBLIC_URL=… <image> check-config` to check a config without starting the server.

Keep `/data` on a local disk. SQLite does not work reliably on network filesystems (NFS, SMB), and Lore warns at start if it finds one. Only one Lore process may use a data directory; a second one refuses to start.

## First-run setup

On first start, Lore has no admin: every page leads to the setup page, and the API answers only health, instance and setup requests. It prints a setup URL with a one-time token in its log:

```
docker logs lore 2>&1 | grep "first-run setup"
```

Open that URL to create the first admin account (a username, an optional email address and a password of at least 12 characters). The setup page shows the address Lore is configured for and warns if you opened it at another one: sign-in cookies only work when `LORE_PUBLIC_URL` matches the address readers use. The token changes at every start until setup is done, and setup can happen only once. If you prefer to choose the token, set `LORE_SETUP_TOKEN` (at least 16 characters); Lore then does not print it. The token exists so that whoever first reaches a fresh instance on a network cannot claim it.

## Accounts and sign-in

There is no open registration. An admin invites each reader with a link that carries a role (`member` or `admin`) and an expiry (7 days by default), works once, and can be revoked. Accepting it asks for a username and a password. Readers sign in with their username or their email address, plus their password. Passkeys arrive in a later version. Admins create invites under **Admin**, **Invite a reader**, and see and change accounts under **Admin**, **Users**.

Every page links to the source code of the version the instance runs (AGPL-3.0 section 13). Images built from this repository record their revision; if you run a modified version, publish your changes and set `LORE_SOURCE__URL` to them.

- Passwords are hashed with Argon2id. They must be at least 12 characters and not on a list of common passwords; there are no other rules.
- Repeated wrong passwords are slowed down: 10 failures for one username or email from one address, 50 from one address, or 100 for one username or email from anywhere, within 15 minutes, and sign-in is refused until the 15 minutes are up. The counters survive a restart.
- Browser sessions last 30 days without use, and at most 90 days (see the `sessions.*` options). Readers change their password, see where they are signed in and sign any of those out on their account page, opened from their name at the top.
- Disabling a reader or changing their role takes effect on their next request.

**Forgotten passwords.** Lore sends no email. An admin makes a reset link for the reader under **Admin**, **Users**; it works once, for 24 hours, and signing in with it ends the reader's other sessions. If you are the only admin and locked out, stop the server and print a reset link from the command line:

```
docker stop lore
docker run --rm -v lore-data:/data -e LORE_PUBLIC_URL=https://<your-domain> <image> issue-reset-link <your-username>
docker start lore
```

## Behind a reverse proxy

The proxy terminates TLS and forwards to port 3000. It must:

- forward `Host`, `X-Forwarded-For` and `X-Forwarded-Proto`;
- not buffer `text/event-stream` responses, and allow long idle times on them (answers stream as server-sent events, with a heartbeat every 15 seconds);
- allow request bodies at least as large as your upload limit.

Tell Lore which proxies to trust, so it reads the real client address from `X-Forwarded-For` (used for rate limits and logs). Headers from any other address are ignored:

```
LORE_SERVER__TRUSTED_PROXIES=172.16.0.0/12
```

### Caddy

```
lore.example.org {
    reverse_proxy lore:3000 {
        flush_interval -1
        transport http {
            read_timeout 1h
        }
    }
    request_body {
        max_size 200MB
    }
}
```

Caddy sets the forwarded headers itself. Set `LORE_SERVER__TRUSTED_PROXIES` to the address Caddy connects from (for example the Docker network's range), or every reader shares one rate-limit bucket. If the setting is missing or wrong, Lore's log says so once and names the address to trust. `/0`, which would trust everyone, is refused.

### nginx

```
server {
    listen 443 ssl;
    server_name lore.example.org;
    # ssl_certificate and ssl_certificate_key as usual

    client_max_body_size 200m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

With nginx on the same host, set `LORE_SERVER__TRUSTED_PROXIES=127.0.0.1` (or the Docker bridge range if nginx runs in a container).

### Traefik

```
services:
  lore:
    image: <registry>/lore-reader:<version>
    volumes: ["lore-data:/data"]
    environment:
      LORE_PUBLIC_URL: "https://lore.example.org"
      LORE_SERVER__TRUSTED_PROXIES: "172.16.0.0/12"
    labels:
      - traefik.enable=true
      - traefik.http.routers.lore.rule=Host(`lore.example.org`)
      - traefik.http.routers.lore.tls.certresolver=letsencrypt
      - traefik.http.services.lore.loadbalancer.server.port=3000
      - traefik.http.services.lore.loadbalancer.responseforwarding.flushinterval=-1
```

## AI providers and search

Reading never needs AI. Search does not need a provider either: the image includes a small embedding model (bge-small-en-v1.5, MIT) that runs inside Lore, and every book you import becomes searchable on its own, with no outbound connection.

Lore talks to AI providers through one OpenAI-compatible adapter, which covers Ollama, llama.cpp server, vLLM, LM Studio, OpenRouter and hosted APIs with a compatible endpoint. Until the admin pages arrive, an admin configures providers with the admin API (`/api/v1/admin/ai`, described in `api/openapi.yaml`):

1. Add a provider with its base URL and key (`POST /api/v1/admin/ai/providers`). The key is stored encrypted under the instance key and never shown again.
2. Check the model in the catalogue (`GET /api/v1/admin/ai/models`), or add it with its prices (`PUT /api/v1/admin/ai/models/<id>`). Prices are in the instance currency per million tokens; set 0 for a free local model. A model with unknown prices is refused while the budget is on.
3. Bind a role (`PUT /api/v1/admin/ai/bindings/chat`, and `extract`, `judge` or `embed`). If the catalogue says the provider may use inputs for training, the binding needs `acknowledgeDataPolicy: true`.
4. Test it (`POST /api/v1/admin/ai/bindings/chat/test`): one tiny call with no book text, reporting latency, model and cost.

Spending has a hard monthly limit (5 USD by default, set at setup or with `PATCH /api/v1/admin/ai/budget`). A call that could take spending past it is refused before anything is sent. Every call is recorded without its content (`GET /api/v1/admin/ai/calls`, with totals and a CSV export); records older than `ai.callRecordRetentionDays` are folded into daily totals.

## Upgrades

Pull the new image and restart the container. On start, if the database schema is older, Lore takes a backup, then migrates, then serves. If a migration fails, the database is left exactly as it was (which is also the state of that backup) and Lore exits with the reason. If the database is newer than the image (you went back a version), Lore refuses to start: run the newer image, or restore a backup taken by this version. Release notes say when a migration may take long or needs you to do something.

## Backups

Lore backs itself up:

- every day at 03:00 UTC (scheduled);
- before every migration and before every bulk or destructive operation;
- on demand, from the admin API, or with the `backup` command while the server is stopped.

A backup is a directory under `/data/backups/` holding a consistent snapshot of the database, the config file and a manifest with the SHA-256 of every file. Book files (sources, images, covers) are not copied into each backup: the manifest names them by path and hash, and Lore keeps every book file a retained backup names until that backup is removed. Scheduled backups are kept for 7 days, plus one per week for 4 weeks. Other backups are kept for 30 days, and the newest 3 of each kind are always kept. A pinned backup is never removed.

Some things to know:

- **Backups hold every reader's data.** They are never downloadable through the web. Anyone with file access to the server can read them.
- **The instance key is not in backups.** Secrets Lore stores, such as AI provider keys (from a later version), are encrypted with the instance key, which Lore creates at first start at `/data/config/instance.key`. Keep a copy of it somewhere safe and separate. Restoring on a machine without it works, except that stored secrets are marked to be entered again. Lore refuses to start if secrets are stored and the key file is missing, so a forgotten mount is noticed. To replace the key, stop the server and run `rotate-instance-key`, then copy the new key file somewhere safe.
- **To move an instance to another disk or machine, copy the whole `/data` volume**, not only the backup directory: a backup refers to the book files under `/data/books/` rather than holding them.
- **Backups on the same disk do not protect against losing that disk.** Point `LORE_PATHS__BACKUPS` at another disk, and copy the backup directory off the machine with your own tools.
- Deleted data stays in backups until they expire.

## Restore

Restore runs with the server stopped, in a one-off container on the same volume:

```
docker stop lore
docker run --rm -v lore-data:/data -e LORE_PUBLIC_URL=https://<your-domain> <image> list-backups
docker run --rm -v lore-data:/data -e LORE_PUBLIC_URL=https://<your-domain> <image> restore <backup-id>
docker start lore
```

Restore checks every hash in the backup's manifest and the database's integrity, takes a backup of the current state first, puts the backup in place, then migrates it if it is older than the image. If the current database is damaged and will not open, restore moves it aside (to `lore.db.corrupt-<time>`, kept for inspection) and goes on. `list-backups` only reads the backup directory, so it is safe to run at any time. A restore signs everyone out and withdraws open invite and reset links, because the backup may hold ones that were ended since. Accounts go back with everything else: a password changed since the backup is the old one again, and someone you disabled or made a member since may be active or an admin again. Check **Admin**, **Users** before you let readers back in. To restore onto a new machine, copy the backup directory there and pass its path instead of the id (mount it into the container, for example with `-v /path/to/backups:/restore:ro` and `restore /restore/<backup-id>`).

## Commands

The image's entry point is the `lore` command:

| Command                       | What it does                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `serve`                       | Start the server (the default).                                                      |
| `check-config`                | Validate the config and print it, with secrets redacted.                             |
| `backup [reason]`             | Take a backup. The server must be stopped; while it runs, use the admin API.         |
| `list-backups`                | List backups, newest first.                                                          |
| `restore <id or path>`        | Restore a backup. The server must be stopped.                                        |
| `issue-reset-link <username>` | Print a single-use password reset link for an admin. The server must be stopped.     |
| `rotate-instance-key`         | Re-encrypt every stored secret under a new instance key. The server must be stopped. |
| `config-reference`            | Print the configuration reference.                                                   |
| `healthcheck`                 | Exit 0 when the local server answers `/healthz`.                                     |
