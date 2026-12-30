# Set up your own Lore Reader

This guide takes you from nothing to a private Lore Reader your household can use: install it, choose who can reach it, create the admin account, connect an AI provider, and keep it safe and up to date. Expect about half an hour, most of it waiting for downloads.

Lore runs as one container with one data volume and one port. It needs no other database or service.

> **This is an alpha.** It is ready for a household that is happy to report problems, not for strangers or for the only copy of anything. Keep your own copies of your books, and keep [backups](#backups) off the machine. [CHANGELOG.md](../../CHANGELOG.md) lists what works and what does not yet.

1. [What you need](#what-you-need)
2. [Choose who can reach it](#choose-who-can-reach-it), and install it
3. [Create the admin account](#create-the-admin-account)
4. [Connect an AI provider](#connect-an-ai-provider), to talk with books
5. [Add books and prepare them](#add-books-and-prepare-them)
6. [Invite your household](#invite-your-household)
7. [Before you rely on it](#before-you-rely-on-it), a short checklist

Later: [upgrades](#upgrades), [backups](#backups), [restore](#restore), [moving](#move-to-another-machine), [forgotten passwords](#forgotten-passwords), [problems](#if-something-goes-wrong). Every config option is in the [configuration reference](configuration.md).

## What you need

- **A computer that stays on**: a home server, an old laptop, a NAS that runs containers, or a small rented server. Two processor cores and 2 GB of memory are enough for a household. Intel, AMD and ARM (Apple silicon, Raspberry Pi 4 or 5 with a 64-bit system) all work.
- **Docker with Compose**: [Docker Desktop](https://docs.docker.com/desktop/) on a Mac or Windows PC, or [Docker Engine](https://docs.docker.com/engine/install/) on Linux. `docker compose version` should print a version.
- **About 1 GB of disk** for Lore, plus your books and backups, on a local disk. Lore tries to keep 256 MB free by stopping imports, but its database and backups still grow, so leave room. SQLite does not work reliably on network drives (NFS, SMB), and Lore warns at start if it finds one.
- **Optional: a key from an AI provider** to talk with books. Reading, notes, read-aloud and search work without one.

Hosts that only run short-lived functions, with no lasting disk, cannot run Lore: it keeps its database and books in files, and works in the background between visits.

## Choose who can reach it

| You want                                                             | Use                                                   | Reachable from                        |
| -------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------- |
| To try it                                                            | [This computer only](#this-computer-only)             | the computer it runs on               |
| A household to use it anywhere, without being on the public internet | [A private network](#a-private-network) (recommended) | devices you have added to the network |
| Readers to need nothing but a web address                            | [Your own domain](#your-own-domain)                   | the whole internet, behind sign-in    |

Whichever you choose, make a folder for Lore, put the `compose.yaml` shown below in it, and run the commands from that folder.

`LORE_PUBLIC_URL` is the address readers type into their browser, and it must match exactly, or signing in will not work. It must be `https`, except on `localhost`. Lore must have a host name to itself: `lore.example.org`, not `example.org/lore`.

### This computer only

```yaml
# compose.yaml
services:
  lore:
    image: ghcr.io/sebstar2000/lore-reader:0.1.0
    restart: unless-stopped
    ports: ["127.0.0.1:3000:3000"]
    environment:
      LORE_PUBLIC_URL: http://localhost:3000
    volumes: ["lore-data:/data"]
    read_only: true
    tmpfs: [/tmp]
volumes:
  lore-data:
    name: lore-data
```

```sh
docker compose up -d
```

`127.0.0.1` in `ports` matters. Without it, Docker opens the port to your whole network, past most firewalls.

You can start here and change the address later: your data stays in the `lore-data` volume.

### A private network

[Tailscale](https://tailscale.com/) joins your own devices into a private network and gives Lore an `https` address that only those devices can open. Nothing is opened on your router.

1. Install Tailscale on the computer that runs Lore and on the devices you read on, signed in to your account. Turn on HTTPS certificates for the network if it asks. On Tailscale's Machines page, open the menu beside the computer that runs Lore and choose **Disable Key Expiry**, or it drops off the network after 180 days.
2. Use the `compose.yaml` from [this computer only](#this-computer-only) with this `environment`. Your computer's full name, ending in `.ts.net`, is in the Tailscale app.

   ```yaml
   environment:
     LORE_PUBLIC_URL: https://<computer>.<network>.ts.net
     LORE_SERVER__TRUSTED_PROXIES: 172.16.0.0/12,192.168.0.0/16
   ```

3. Start Lore, then have Tailscale pass the address on to it. It keeps doing so in the background:

   ```sh
   docker compose up -d
   tailscale serve --bg 3000
   ```

4. Let other people in. On the Machines page, [share](https://tailscale.com/docs/features/sharing) this one computer with each person. They accept with their own free Tailscale account, install the app, and see that computer and nothing else of yours. They then open the same full `.ts.net` address. They still need a [Lore invite](#invite-your-household) to sign in.

Use `tailscale serve`, not `tailscale funnel`: funnel puts the address on the public internet. `tailscale serve reset` turns it off.

### Your own domain

This suits a rented server, or a home connection where you can forward ports 80 and 443. Anyone on the internet can reach the sign-in page, so start on a private network if you can, and read [before you rely on it](#before-you-rely-on-it) first.

1. Point a name such as `lore.example.org` at the machine (an `A` record, and `AAAA` for IPv6), and let ports 80 and 443 through its firewall.
2. Use this `compose.yaml`, with your name in both places. [Caddy](https://caddyserver.com/) gets and renews the `https` certificate by itself. Lore's own port is not opened at all.

   ```yaml
   # compose.yaml
   services:
     lore:
       image: ghcr.io/sebstar2000/lore-reader:0.1.0
       restart: unless-stopped
       environment:
         LORE_PUBLIC_URL: https://lore.example.org
         LORE_SERVER__TRUSTED_PROXIES: 172.16.0.0/12,192.168.0.0/16
       volumes: ["lore-data:/data"]
       read_only: true
       tmpfs: [/tmp]
     caddy:
       image: caddy:2
       restart: unless-stopped
       command: caddy reverse-proxy --from lore.example.org --to lore:3000
       ports: ["80:80", "443:443"]
       volumes: ["caddy-data:/data"]
   volumes:
     lore-data:
       name: lore-data
     caddy-data:
   ```

3. Start both: `docker compose up -d`.

`LORE_SERVER__TRUSTED_PROXIES` lets Lore see each reader's real address, which its limits on wrong passwords need. The ranges are the ones Docker uses for its own networks; Lore ignores the header from anyone else.

### Other ways

- **Plain `http` on a home network**: set `LORE_PUBLIC_URL` to `http://<address>:3000`, add `LORE_ALLOW_INSECURE_HTTP: "true"` and use `ports: ["3000:3000"]`. Passwords then cross your network unencrypted, so prefer a private network.
- **A proxy you already run**: see [use your own reverse proxy](#use-your-own-reverse-proxy).
- **Building the image yourself**: from a checkout, `docker build --build-arg SOURCE_REVISION=$(git rev-parse HEAD) -t lore-reader .`, then use `image: lore-reader`.
- **A folder instead of a named volume**: Lore runs as user 1000, so create the folder and run `sudo chown 1000:1000 <folder>` first, or it stops with "not writable".

## Create the admin account

On first start every page leads to setup, which needs a one-time link from Lore's log, so nobody else can claim your instance first:

```sh
docker compose logs lore | grep "first-run setup"
```

Open the `/setup?token=…` address in that line. The token changes each time Lore restarts until setup is done.

- Choose a username and a password of at least 12 characters. A long phrase is easiest to remember.
- Set the **monthly AI spending limit**. Lore stops calling paid AI once it is reached. It costs nothing until you connect a provider.
- Leave the sample book ticked: it is useful for checking that everything works.
- Tick Project Gutenberg if you want readers to add free public-domain books themselves.

If the page warns that the address does not match, correct `LORE_PUBLIC_URL`, run `docker compose up -d` and open the new link from the log.

You can read now. The rest adds conversation and people.

## Connect an AI provider

Lore sends book text to the provider you choose, so choose one you are happy with. [OpenRouter](https://openrouter.ai/) is the simplest: one account and one key, for many models.

1. At OpenRouter, add a little credit, create a key, and give the key its own spending limit. In its privacy settings, turn off providers that may train on what they are sent.
2. In Lore, open **Admin**, then **AI providers**. Under **Add a provider**, enter a name, the API address `https://openrouter.ai/api/v1` and the key. Lore encrypts the key and never shows it again.
3. Under **Conversations**, keep the suggested model and choose **Use this model**. Read the data notes, tick the box and choose it again. This lets readers talk with books.
4. Do the same under **Preparing books**. This is the model that reads a whole book once, to learn its characters or ideas. Choosing one also turns on a small check of every new book, described below.
5. Choose **Test** beside each. A test costs a fraction of a cent and sends no book text.

**What it costs.** With the suggested model, our own test runs cost about US$0.08 to prepare a short novel and US$0.17 for a book of philosophy, and well under a cent for an answer. Lore shows an estimate before preparing a book, and its estimates run high on purpose. **Admin**, **AI budget** shows this month's spending.

**What is sent.** A question sends the parts of the book it needs, never past where the reader is unless they have opened the whole book, with the conversation so far. Preparing a book sends its full text, private books included. Once a model is chosen for **Preparing books**, adding any book, private ones included, also sends its title, subjects, section titles and short samples of its text, so Lore can tell chapters from notes and adverts. To stop that, clear **Check new books with AI** under **Admin**, **Library settings**. Search sends nothing: it uses a small model inside Lore. Read-aloud sends nothing either: it offers only voices installed on the device.

### Use a model on your own computer

LM Studio, Ollama and other servers with an OpenAI-compatible API work, and nothing leaves your network. Small models give weaker answers, and none has been tested with this version.

From inside the container, `localhost` is the container itself. Use `http://host.docker.internal:1234/v1` for LM Studio or `http://host.docker.internal:11434/v1` for Ollama. On Linux, also add `extra_hosts: ["host.docker.internal:host-gateway"]` to the `lore` service, and let the model server accept connections from Docker's network.

Lore lists only the models it knows, and there is no page for adding one yet. Signed in as an admin, open the browser's developer console on any Lore page and run this, with your model's exact name and context size:

```js
await fetch("/api/v1/admin/ai/models/local:my-model", {
  method: "PUT",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    adapter: "openai-compatible",
    model: "my-model",
    roles: ["chat", "extract"],
    contextWindow: 32768,
    maxOutput: 4096,
    prices: { input: 0, output: 0 },
  }),
}).then((r) => r.status);
```

It answers `201`. Reload **AI providers** and the model is in the lists. The same call adds any hosted model that is missing: give its real prices per million tokens, because a model with unknown prices is refused while the budget is on.

## Add books and prepare them

**Add books** takes EPUB and TXT files without copy protection. Each book can be read at once, and searched by meaning a few minutes later, at no cost.

To let readers talk with characters or the author, prepare the book:

1. On the book's page, open **Kind of book: Change** and choose **Fiction** or **Essays, philosophy and politics**, if Lore has not already.
2. Open **Admin**, **Book knowledge**, and choose **Plan a run**.
3. Open **AI jobs and approvals**. Check the estimate and who receives the text, set a cap if you like, and choose **Approve**. A short novel takes from a few minutes to an hour, and carries on after a restart.

Until then, readers can still ask the book itself, and select words to have them explained. **Admin** also has the settings for voices and content, which suit a look before children or sensitive books are involved.

## Invite your household

There is no open registration. Open **Admin**, **Invite a reader**, create a link and send it to one person. It works once, for 7 days unless you change that, and you can revoke it. They choose their own username and password.

Members see the shared library, and their own notes, highlights and conversations. An admin cannot read those in Lore, but can see which books were added and how much each person reads. Make someone an admin only if they should also manage books, keys and spending.

On a phone, open the address in the browser and use **Add to Home Screen**. Lore needs a connection: there is no offline reading or app yet.

## Before you rely on it

- [ ] `LORE_PUBLIC_URL` starts with `https`, unless it is `localhost`.
- [ ] From another device, `http://<machine>:3000` does **not** open. Only the `https` address does.
- [ ] Admin passwords are long and used nowhere else. There is no second factor or passkey yet, so on a public address the password is the only lock.
- [ ] The AI budget is on, and the key has its own spending limit at the provider. Lore's limit is its own count; the provider's holds even if the key leaks.
- [ ] The instance key is saved somewhere safe: `docker compose cp lore:/data/config/instance.key ./lore-instance.key`.
- [ ] A copy of the data goes to another disk or machine regularly ([backups](#backups)).
- [ ] You have [restored a backup](#restore) once on this machine, before there was anything to lose, and Lore came back.
- [ ] You know how to [upgrade](#upgrades), and you watch the repository's releases for security fixes (**Watch**, **Custom**, **Releases**).

## Upgrades

Read the [release notes](../../CHANGELOG.md), change the version in `compose.yaml`, then:

```sh
docker compose pull
docker compose up -d
```

If the database needs changing, Lore takes a backup first, then changes it, then starts. If that fails, the database is left exactly as it was and the log says why. To go back to an older version afterwards, restore the backup it took: an older version refuses to open a newer database.

## Backups

Lore backs itself up:

- every day at 03:00 UTC (scheduled);
- before every migration and before every bulk or destructive operation;
- on demand, from the admin API, or with the `backup` command while the server is stopped.

A backup is a directory under `/data/backups/` holding a consistent snapshot of the database, the config file and a manifest with the SHA-256 of every file. Book files (sources, images, covers) are not copied into each backup: the manifest names them by path and hash, and Lore keeps every book file a retained backup names until that backup is removed. Scheduled backups are kept for 7 days, plus one per week for 4 weeks. Other backups are kept for 30 days, and the newest 3 of each kind are always kept. A pinned backup is never removed.

Some things to know:

- **Backups hold every reader's data.** They are never downloadable through the web. Anyone with file access to the server can read them.
- **The instance key is not in backups.** Secrets Lore stores, such as AI provider keys, are encrypted with the instance key, which Lore creates at first start at `/data/config/instance.key`. Keep a copy of it somewhere safe and separate: `docker compose cp lore:/data/config/instance.key ./lore-instance.key`. Restoring on a machine without it works, except that stored secrets are marked to be entered again. Lore refuses to start if secrets are stored and the key file is missing, so a forgotten mount is noticed. To replace the key, stop the server and run `rotate-instance-key`, then copy the new key file somewhere safe.
- **To move an instance to another disk or machine, copy the whole `/data` volume** ([how](#move-to-another-machine)), not only the backup directory: a backup refers to the book files under `/data/books/` rather than holding them.
- **Backups on the same disk do not protect against losing that disk.** Point `LORE_PATHS__BACKUPS` at another disk, and copy the backup directory off the machine with your own tools.
- Deleted data stays in backups until they expire.

## Restore

Restore runs with the server stopped, in a one-off container on the same volume:

```sh
docker compose stop lore
docker compose run --rm lore list-backups
docker compose run --rm lore restore <backup-id>
docker compose start lore
```

A restore puts accounts back as they were too. It signs everyone out and withdraws open invite and reset links, a password changed since the backup is the old one again, and someone you disabled or made a member since may be active or an admin again. Check **Admin**, **Users** before you let readers back in.

Restore checks every hash in the backup's manifest and the database's integrity, takes a backup of the current state first, puts the backup in place, then migrates it if it is older than the image. If the current database is damaged and will not open, restore moves it aside (to `lore.db.corrupt-<time>`, kept for inspection) and goes on. `list-backups` only reads the backup directory, so it is safe to run at any time. To restore onto a new machine, copy the backup directory there and pass its path instead of the id (mount it into the container, for example with `-v /path/to/backups:/restore:ro` and `restore /restore/<backup-id>`).

## Move to another machine

Stop Lore, pack the whole volume, and unpack it on the new machine before Lore starts there for the first time:

```sh
# On the old machine
docker compose stop lore
docker run --rm -v lore-data:/data:ro -v "$PWD":/out alpine tar czf /out/lore-data.tgz -C /data .

# On the new machine, in the folder holding lore-data.tgz
docker volume create lore-data
docker run --rm -v lore-data:/data -v "$PWD":/in:ro alpine tar xzf /in/lore-data.tgz -C /data
```

Then copy your `compose.yaml` across and start it. If the address changes, change `LORE_PUBLIC_URL` too. The archive holds every reader's data and the instance key, so treat it like a password and delete it afterwards. Do not run both copies.

## Forgotten passwords

Lore sends no email. An admin opens **Admin**, **Users**, makes a **Password reset link** for the person and sends it to them privately. It works once, for 24 hours, and signing in with it ends their other sessions.

If you are the only admin and locked out, print a link for yourself from the command line:

```sh
docker compose stop lore
docker compose run --rm lore issue-reset-link <username>
docker compose start lore
```

## If something goes wrong

`docker compose ps` shows whether Lore is healthy, and `docker compose logs lore` says why it is not. A line starting `config error` names the setting to fix.

| What you see                                  | What to do                                                                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| "not writable" for `/data`                    | You are using a folder: `sudo chown 1000:1000 <folder>`.                                                                                         |
| Signing in does nothing, or a form is refused | `LORE_PUBLIC_URL` differs from the address in the browser. Correct it and run `docker compose up -d`.                                            |
| The setup link is refused                     | Lore restarted since. Take the newest line from the log.                                                                                         |
| Caddy shows a certificate error               | The name does not point here yet, or ports 80 and 443 are closed. See `docker compose logs caddy`.                                               |
| "Too many" wrong passwords                    | Wait up to 15 minutes. If everyone is locked out together, `LORE_SERVER__TRUSTED_PROXIES` is missing or wrong: the log names the address to add. |
| Answers arrive all at once, or are cut off    | Your proxy holds back streamed responses. See [use your own reverse proxy](#use-your-own-reverse-proxy).                                         |
| An AI test fails                              | Check the key, its credit and the address. From a container, a model on the same computer is at `host.docker.internal`, not `localhost`.         |
| "another process is using the database"       | Two copies of Lore share the volume. Stop one.                                                                                                   |

Otherwise [open an issue](https://github.com/Sebstar2000/lore-reader/issues) with the version from the foot of the page. Leave out book text, names and keys. Report security problems privately, as [SECURITY.md](../../SECURITY.md) describes.

## Use your own reverse proxy

If you already run a proxy, use it instead of the Caddy container in [your own domain](#your-own-domain). The proxy terminates TLS and forwards to port 3000. It must:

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

Caddy sets the forwarded headers itself. Set `LORE_SERVER__TRUSTED_PROXIES` to the address Caddy connects from (for example the Docker network's range), or all readers share one limit on requests and wrong passwords. If it is missing or wrong, Lore's log says so once and names the address to trust. `/0`, which would trust everyone, is refused.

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

With nginx on the same machine and Lore in Docker, set `LORE_SERVER__TRUSTED_PROXIES=172.16.0.0/12,192.168.0.0/16` and publish Lore's port as `127.0.0.1:3000:3000`: nginx's requests reach Lore from Docker's own network. If Lore runs outside Docker, use `127.0.0.1`.

### Traefik

```
services:
  lore:
    image: ghcr.io/sebstar2000/lore-reader:0.1.0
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

## Accounts and sign-in in detail

- Readers sign in with their username or email address, plus their password. Passwords are hashed with Argon2id. They must be at least 12 characters and not on a list of common passwords; there are no other rules.
- Browser sessions last 30 days without use, and at most 90 days (see the `sessions.*` options). Readers change their password, see where they are signed in and sign any of those out on their account page, opened from their name at the top.
- To choose the setup token yourself, set `LORE_SETUP_TOKEN` (at least 16 characters); Lore then does not print it.
- Admins change roles, disable accounts and make reset links under **Admin**, **Users**. Changes apply straight away.
- Repeated wrong passwords are slowed down: 10 failures for one username or email from one address, 50 from one address, or 100 for one username or email from anywhere, within 15 minutes. Sign-in is then refused until the 15 minutes are up.
- Every page links to the source code of the version the instance runs (AGPL-3.0 section 13). If you run a modified version, publish your changes and set `LORE_SOURCE__URL` to them.

## Commands

Run these with `docker compose run --rm lore <command>`. The ones that need the server stopped say so: run `docker compose stop lore` first and `docker compose start lore` after.

| Command                       | What it does                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `serve`                       | Start the server (the default).                                                      |
| `check-config`                | Validate the config and print it, with secrets redacted.                             |
| `backup [reason]`             | Take a backup. The server must be stopped; while it runs, use the admin API.         |
| `list-backups`                | List backups, newest first.                                                          |
| `restore <id or path>`        | Restore a backup. The server must be stopped.                                        |
| `issue-reset-link <username>` | Print a single-use password reset link for a reader. The server must be stopped.     |
| `rotate-instance-key`         | Re-encrypt every stored secret under a new instance key. The server must be stopped. |
| `config-reference`            | Print the configuration reference.                                                   |
| `healthcheck`                 | Exit 0 when the local server answers `/healthz`.                                     |
