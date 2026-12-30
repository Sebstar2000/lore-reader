# Set up your own Lore Reader

This guide takes you from nothing to a private Lore Reader your household can use: install it, choose who can reach it, create the admin account, connect an AI provider, and keep it safe and up to date. Allow an hour the first time, longer for your own domain or a model on your own computer.

Lore runs as one container with one data volume and one port. It needs no other database or service.

> **This is an alpha.** It is ready for a household that is happy to report problems, not for strangers or for the only copy of anything. Keep your own copies of your books, and keep [a full copy](#keep-a-full-copy-somewhere-else) off the machine. [CHANGELOG.md](../../CHANGELOG.md) lists what works and what does not yet.

1. [What you need](#what-you-need)
2. [Choose who can reach it](#choose-who-can-reach-it), and install it
3. [Create the admin account](#create-the-admin-account)
4. [Connect an AI provider](#connect-an-ai-provider), to talk with books
5. [Add books and prepare them](#add-books-and-prepare-them)
6. [Invite your household](#invite-your-household)
7. [Before you rely on it](#before-you-rely-on-it), a short checklist

Later: [upgrades](#upgrades), [backups](#backups), [a full copy](#keep-a-full-copy-somewhere-else), [restore](#restore), [moving](#move-to-another-machine), [forgotten passwords](#forgotten-passwords), [problems](#if-something-goes-wrong). Every config option is in the [configuration reference](configuration.md).

## What you need

- **A computer that stays on**: a home server, an old laptop, a NAS that runs containers, or a small rented server. Two processor cores and 2 GB of memory are a sensible start for a household. The image runs on 64-bit Intel, AMD and ARM. Making a book searchable is the slowest work, and takes longer on a small ARM board such as a Raspberry Pi. A model on the same computer needs far more than this.
- **Docker with Compose**: [Docker Desktop](https://docs.docker.com/desktop/) on a Mac or Windows PC, or [Docker Engine](https://docs.docker.com/engine/install/) on Linux. Start it, then check that `docker info` and `docker compose version` both answer without an error. On Linux, a "permission denied" means your user may not use Docker yet: put `sudo` before each `docker` command, or follow [Docker's steps](https://docs.docker.com/engine/install/linux-postinstall/).
- **A terminal**: Terminal on a Mac or Linux. On Windows, use a [WSL](https://docs.docker.com/desktop/features/wsl/) terminal: some commands here do not work in PowerShell.
- **About 1 GB of disk** for Lore, plus your books and backups, on a local disk. Lore tries to keep 256 MB free by stopping imports, but its database and backups still grow, so leave room. SQLite does not work reliably on network drives (NFS, SMB), and Lore warns at start if it finds one.
- **Optional: a key from an AI provider** to talk with books. Reading, notes, read-aloud and search work without one.

Hosts that only run short-lived functions, with no lasting disk, cannot run Lore: it keeps its database and books in files, and works in the background between visits.

## Choose who can reach it

| You want                                                             | Use                                                   | Reachable from                        |
| -------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------- |
| To try it                                                            | [This computer only](#this-computer-only)             | the computer it runs on               |
| A household to use it anywhere, without being on the public internet | [A private network](#a-private-network) (recommended) | devices you have added to the network |
| Readers to need nothing but a web address                            | [Your own domain](#your-own-domain)                   | the whole internet, behind sign-in    |

Whichever you choose, make a folder for Lore (`mkdir lore && cd lore`), save the `compose.yaml` shown below in it with a text editor, and run every command from that folder. Replace anything in `<angle brackets>`, and the example address `lore.example.org`, with your own.

If you tried Lore with the single command in the README, remove that container first with `docker rm -f lore`. Both use port 3000 and the same data. The data stays, in the `lore-data` volume, and Compose may warn that it did not create that volume, which is fine.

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
networks:
  default:
    ipam:
      config: [{ subnet: 172.30.90.0/24 }]
```

```sh
docker compose up -d
docker compose ps
```

Lore is ready when `ps` says `healthy`, usually within a minute. If it does not, `docker compose logs lore` says why.

The `networks` part gives Lore a small Docker network with known addresses, which the other setups use. If Docker says the range overlaps another network, change `172.30.90` to other numbers wherever it appears.

`127.0.0.1` in `ports` matters. Without it, Docker opens the port to your whole network, past most firewalls.

You can start here and change the address later: your data stays in the `lore-data` volume.

### A private network

[Tailscale](https://tailscale.com/) joins your own devices into a private network and gives Lore an `https` address that only those devices can open. Nothing is opened on your router. We have not tried these steps from start to finish with this version, so please report what differs.

1. Install Tailscale on the computer that runs Lore and on the devices you read on, signed in to your account. By default each device must sign in again every 180 days, and Lore's computer drops off the network if it does not. Either note the date, or choose **Disable Key Expiry** for that one computer on Tailscale's Machines page. That is convenient, but the computer then stays trusted until you remove it.
2. Use the `compose.yaml` from [this computer only](#this-computer-only) with this `environment`. Your computer's full name, ending in `.ts.net`, is in the Tailscale app.

   ```yaml
   environment:
     LORE_PUBLIC_URL: https://<computer>.<network>.ts.net
     LORE_SERVER__TRUSTED_PROXIES: 172.30.90.1
   ```

   The second line lets Lore see which device each request comes from, which its limits on wrong passwords need. It names Docker's own end of Lore's network, where Tailscale's requests arrive. Docker Desktop may use another address: once you have opened Lore from a second device, run `docker compose logs lore | grep TRUSTED_PROXIES`. If it prints a line, put the address from that line here instead.

3. Start Lore, then have Tailscale pass the address on to it. It keeps doing so in the background:

   ```sh
   docker compose up -d
   tailscale serve --bg 3000
   tailscale serve status
   ```

   On Linux, `tailscale serve` may need `sudo`. The first time, it may print a link where you agree to turn on HTTPS for your network. The address that `status` shows must be the one in `LORE_PUBLIC_URL`.

4. Let other people in. On the Machines page, [share](https://tailscale.com/docs/features/sharing) this one computer with each person. They accept with their own Tailscale account (don't share yours), install the app, and open the same full `.ts.net` address. They still need a [Lore invite](#invite-your-household) to sign in.

   Sharing gives them the whole computer, not only Lore: with Tailscale's starting policy they can reach anything it offers, such as file sharing or remote login. To leave them only Lore, edit **Access controls**: allow `autogroup:shared` the port `443` and nothing else, and narrow the starting rule that allows everyone everything to `autogroup:member`.

Use `tailscale serve`, not `tailscale funnel`: funnel puts the address on the public internet. `tailscale serve --https=443 off` stops serving Lore; `tailscale serve reset` clears everything this computer serves.

### Your own domain

This suits a rented server, or a home connection where you can forward ports 80 and 443. Anyone on the internet can reach the sign-in page, so start on a private network if you can, and read [before you rely on it](#before-you-rely-on-it) first.

1. Point a name such as `lore.example.org` at your public address with an `A` record. Add an `AAAA` record only if IPv6 reaches the machine: a broken one stops some visitors, and can stop the certificate.
2. Let ports 80 and 443 through the machine's firewall. At home, also forward both from your router to this machine. If your router's own internet address differs from the one websites see, your provider shares it between customers and forwarding cannot work: use a private network instead. Nothing else on the machine may be using the two ports.
3. Use this `compose.yaml`, with your name in both places. [Caddy](https://caddyserver.com/) gets and renews the `https` certificate by itself. Lore's own port is not opened at all.

   ```yaml
   # compose.yaml
   services:
     lore:
       image: ghcr.io/sebstar2000/lore-reader:0.1.0
       restart: unless-stopped
       environment:
         LORE_PUBLIC_URL: https://lore.example.org
         LORE_SERVER__TRUSTED_PROXIES: 172.30.90.0/24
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
   networks:
     default:
       ipam:
         config: [{ subnet: 172.30.90.0/24 }]
   ```

4. Start both with `docker compose up -d`, then open the address from outside your home, such as a phone with Wi-Fi off. `docker compose logs caddy` explains a certificate that does not arrive.

`LORE_SERVER__TRUSTED_PROXIES` lets Lore see each reader's real address, which its limits on wrong passwords need. The range is the network that only Lore and Caddy share. Caddy throws away any address a visitor claims to have, and Lore ignores the header from anyone else, so add nothing else to this `compose.yaml` that readers could reach Lore through.

### Other ways

- **Plain `http` on a home network**: set `LORE_PUBLIC_URL` to `http://<address>:3000`, add `LORE_ALLOW_INSECURE_HTTP: "true"` and use `ports: ["3000:3000"]`. Passwords then cross your network unencrypted, so prefer a private network.
- **A proxy you already run**: see [use your own reverse proxy](#use-your-own-reverse-proxy).
- **Building the image yourself**: from a checkout, `docker build --build-arg SOURCE_REVISION=$(git rev-parse HEAD) -t lore-reader .`, then use `image: lore-reader`.
- **A folder instead of a named volume**: Lore runs as user 1000, so create the folder and run `sudo chown 1000:1000 <folder>` and `sudo chmod 700 <folder>` first. Without the first it stops with "not writable"; without the second, other users of the computer may read everyone's books and notes.

## Create the admin account

On first start every page leads to setup, which needs a one-time link from Lore's log, so nobody else can claim your instance first:

```sh
docker compose logs lore | grep "first-run setup"
```

If nothing is printed, Lore is still starting: wait a few seconds and try again. Open the `/setup?token=…` address in that line, and share it with nobody: whoever opens it first becomes the admin. The token changes each time Lore restarts until setup is done.

- Choose a username and a password of at least 12 characters. A long phrase is easiest to remember.
- Set the **monthly AI spending limit**. Lore stops calling paid AI once it is reached. It is Lore's own estimate, from the prices it is told, so the provider's bill can differ a little.
- Leave the sample book ticked: it is useful for checking that everything works.
- Tick Project Gutenberg if you want readers to add free public-domain books themselves.

If the page warns that the address does not match, correct `LORE_PUBLIC_URL`, run `docker compose up -d` and open the new link from the log.

You can read now. The rest adds conversation and people.

## Connect an AI provider

Lore sends book text to the provider you choose, so choose one you are happy with. [OpenRouter](https://openrouter.ai/) is the simplest: one account and one key, for many models.

OpenRouter passes what it is sent on to the company that runs the model.

1. At OpenRouter, add a little credit, create a key, and give the key its own spending limit. In its privacy settings, turn off providers that may train on what they are sent.
2. In Lore, open **Admin**, then **AI providers**. Under **Add a provider**, enter a name, the API address `https://openrouter.ai/api/v1` and the key. Lore encrypts the key and never shows it again.
3. Under **Conversations**, keep the suggested model and choose **Use this model**. Read the data notes, tick the box and choose it again. This lets readers talk with books.
4. Do the same under **Preparing books**. This is the model that reads a whole book once, to learn its characters or ideas. Choosing one also turns on a small check of every new book as it is uploaded, described under **What is sent**. If you don't want it, turn it off there before you add books.
5. Choose **Test** beside each. A test makes a few short requests, which cost a fraction of a cent with the suggested model, and sends no book text.

**What it costs.** In our own few test runs in December 2026, the suggested model cost about US$0.08 to prepare a short novel, US$0.17 for a book of philosophy, and well under a cent for an answer. Prices change, and other models can cost many times more. Lore shows an estimate before preparing a book, and its estimates run high on purpose. **Admin**, **AI budget** shows this month's spending.

**What is sent.** Reading, notes and read-aloud send nothing. The rest depends on what you turn on:

| When                                                      | What goes to the provider                                                                                                                                                                                                              |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A reader asks something, or uses "Explain this"           | The parts of the book it needs and the conversation so far. Nothing past the reader's place, unless they have opened the whole book.                                                                                                   |
| Someone uploads any book, private ones included           | Only once a model is chosen for **Preparing books**: the title, subjects, section titles, up to 900 characters of each section (all of a short one) and three more extracts. It happens as soon as the file is uploaded, before "Add". |
| An admin approves preparing a book, private ones included | Its full text.                                                                                                                                                                                                                         |
| A book is made searchable, or searched                    | Nothing with the search model inside Lore, which is what you get unless you change it. If you choose another model for search, it receives every book's text and every search.                                                         |

To stop the check of new books, clear **Check new books with AI** under **Admin**, **Library settings** before anyone uploads. That stops only the check, not preparing or conversation. If a fallback model was set through the API, text can also go to its provider; the **AI providers** page names any fallbacks.

### Use a model on your own computer

LM Studio, Ollama and other servers with an OpenAI-compatible API should work, but none has been tested with this version. Small models give weaker answers, and may fail at preparing books.

1. **Get the model running first.** Download it, load it, and ask it something in its own app. Set its context length to at least 32,768 tokens there: some servers start much lower and silently drop what does not fit.
2. **Let the container reach it.** From inside the container, `localhost` is the container itself, so Lore uses `host.docker.internal`. Model servers listen only on the computer itself unless told otherwise. Docker Desktop on a Mac or Windows PC can usually reach them as they are. If the check in step 3 fails there, turn on **Serve on Local Network** in LM Studio, or set `OLLAMA_HOST=0.0.0.0` for Ollama, and block the port from the rest of your network with the computer's firewall, because these servers ask for no password.

   On Linux, add `extra_hosts: ["host.docker.internal:host-gateway"]` to the `lore` service, and have the model server listen on Docker's own address, which other machines cannot use. For Ollama that is usually `OLLAMA_HOST=172.17.0.1`; `ip addr show docker0` shows yours. A firewall on the computer may also need to allow Docker's networks.

3. **Check it from Lore's side**, with port `11434` for Ollama or `1234` for LM Studio. It should list your model:

   ```sh
   docker compose exec lore node -e 'fetch("http://host.docker.internal:11434/v1/models").then((r) => r.text()).then(console.log, console.error)'
   ```

4. **Add the provider** in Lore, with the address `http://host.docker.internal:11434/v1` (or port `1234`). Leave the key empty if the server has none.
5. **Register the model**, as below, then choose it under **Conversations** and **Preparing books**, and **Test** both.

For nothing to leave your computer, check all of these: the model for each role, any fallbacks and the search model are local; no other provider is turned on; and the model is not one your server passes on to a cloud service, as some Ollama models are.

Lore lists only the models it knows, and there is no page for adding one yet. Signed in as an admin, open the browser's developer console on any Lore page and run this, with the model's exact name from step 3 and the context length you set in step 1:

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

It answers `201`. Reload **AI providers** and the model is in the lists. The same call adds any hosted model that is missing: give its real limits, and its real prices per million tokens, because the spending limit counts from them and a model with unknown prices is refused while the budget is on.

## Add books and prepare them

**Add books** takes EPUB and TXT files without copy protection. Each book can be read at once, and searched by meaning a few minutes later, at no cost.

Readers can talk with the book, and usually its author, straight away. Characters need the book to be prepared first, and authors answer better once it is:

1. On the book's page, open **Kind of book: Change** and choose **Fiction** or **Essays, philosophy and politics**, if Lore has not already.
2. Open **Admin**, **Book knowledge**, and choose **Plan a run**.
3. Open **AI jobs and approvals**. Check the estimate and who receives the text, set a cap if you like, and choose **Approve**. It carries on after a restart.

How long it takes depends on the model and provider. **Admin** also has the settings for voices and content, which suit a look before children or sensitive books are involved.

## Invite your household

There is no open registration. Open **Admin**, **Invite a reader**, create a link and send it to one person. It works once, for 7 days unless you change that, and you can revoke it. They choose their own username and password.

Members see the shared library, and their own notes, highlights and conversations. Nothing in Lore shows an admin another person's notes or conversations, though it does show which books were added and how much each person reads. That is a courtesy, not a wall:

- An admin can make a password reset link for anyone, and could use it to sign in as them. The person would notice: their old password stops working and they are signed out everywhere.
- Whoever runs the computer can read everything in the data and its backups.

Tell your readers this, and make someone an admin only if they should have that reach, as well as books, keys and spending.

On a phone, open the address in the browser and use **Add to Home Screen**. Lore needs a connection: there is no offline reading or app yet.

## Before you rely on it

- [ ] `LORE_PUBLIC_URL` starts with `https`, unless it is `localhost`.
- [ ] From another device, `http://<machine>:3000` does **not** open. Only the `https` address does.
- [ ] Admin passwords are long and used nowhere else. There is no second factor or passkey yet, so on a public address the password is the only lock.
- [ ] The AI budget is on, and the key has its own spending limit at the provider. Lore's limit is its own count; the provider's holds even if the key leaks.
- [ ] [A full copy](#keep-a-full-copy-somewhere-else) goes to another machine regularly, and you have opened one there once.
- [ ] You have [restored a backup](#restore) once on this machine, before there was anything to lose, and Lore came back.
- [ ] You know how to [upgrade](#upgrades), and you watch the repository's releases for security fixes (**Watch**, **Custom**, **Releases**).

## Upgrades

1. Read the [release notes](../../CHANGELOG.md), and write down the version you run now.
2. Make [a full copy](#keep-a-full-copy-somewhere-else), and leave Lore stopped or start it again.
3. Change the version in `compose.yaml`, then:

   ```sh
   docker compose pull lore
   docker compose up -d
   docker compose ps
   docker compose logs --tail 50 lore
   ```

4. When `ps` says `healthy`, sign in and open a book.

If the database needs changing, Lore takes a backup first, then changes it, then starts. If that fails, the database is left exactly as it was and the log says why.

**To go back**, use the backup Lore took just before the change. `list-backups` shows it as `pre-migration`. An older version refuses to open a newer database, and restoring with the newer version would change the database again, so put the old version back first:

```sh
docker compose stop lore
# now put the old version back in compose.yaml
docker compose pull lore
docker compose run --rm lore list-backups
docker compose run --rm lore restore <backup-id>
docker compose up -d
```

Anything written since that backup, such as notes and conversations, is not in the older version. If `list-backups` shows no `pre-migration` backup from the upgrade, the database did not change and the old version can simply start.

Never run `docker compose down -v`: the `-v` deletes your data and its backups.

## Backups

Lore backs itself up:

- every day at 03:00 UTC;
- before every migration and before every bulk or destructive operation;
- on demand, from the admin API, or with the `backup` command while the server is stopped.

These backups undo a mistake or a bad upgrade **on this machine**. They do not survive losing it: they sit in the same volume, under `/data/backups/`, and a backup does not contain your books. It holds the database, the config file and a list of the book files with their hashes; the files themselves (sources, images, covers) stay under `/data/books/`, where Lore keeps every one that a retained backup names. **Copying the backup folder elsewhere is therefore not enough to recover.** For that, keep [a full copy](#keep-a-full-copy-somewhere-else).

- Scheduled backups are kept for 7 days, plus one per week for 4 weeks. Other backups are kept for 30 days, and the newest 3 of each kind are always kept. A pinned backup is never removed.
- **Backups hold every reader's data.** They are never downloadable through the web, but anyone with file access to the server can read them. Deleted data stays in them until they expire.
- `LORE_PATHS__BACKUPS` puts them on another disk. It is a path inside the container, so mount the disk there too: `volumes: ["lore-data:/data", "/mnt/disk/lore-backups:/backups"]` with `LORE_PATHS__BACKUPS: /backups`, and give the folder to user 1000 (`sudo chown 1000:1000 /mnt/disk/lore-backups`). It still holds no books.

**The instance key.** Secrets Lore stores, such as AI provider keys, are encrypted with a key Lore creates at first start, `/data/config/instance.key`. It is not in backups. It is in a full copy. If it is lost, everything else still works and you enter the provider keys again. Lore refuses to start if secrets are stored and the key file is missing, so a forgotten mount is noticed. To replace it, stop the server and run `rotate-instance-key`, then make a new full copy.

## Keep a full copy somewhere else

A full copy is the whole `lore-data` volume in one file: books, database, backups, config and instance key. Make one regularly, before every upgrade and before every restore. Lore must be stopped while it is made, for a minute or so:

```sh
docker compose stop lore
(umask 077; docker run --rm -v lore-data:/data:ro alpine tar cz -C /data . > lore-data.tgz)
docker compose start lore
tar tzf lore-data.tgz > /dev/null && echo "The copy is readable"
```

Then move `lore-data.tgz` and a copy of your `compose.yaml` to another machine or an encrypted drive, with a date in the name. If backups are on another disk through `LORE_PATHS__BACKUPS`, copy that folder too.

The file holds everyone's books and notes together with the key that unlocks your provider keys, so treat it like a password: readable by you alone, never in a shared folder, and never in a Git repository.

**Try it once on another computer**, before you need it. This opens the copy in a volume of its own, on port 3001:

```sh
docker volume create lore-test
docker run --rm -i -v lore-test:/data alpine tar xz -C /data < lore-data.tgz
docker run -d --name lore-test -p 127.0.0.1:3001:3000 -v lore-test:/data \
  -e LORE_PUBLIC_URL=http://localhost:3001 ghcr.io/sebstar2000/lore-reader:0.1.0
```

Open `http://localhost:3001`, sign in with your usual password, and open a book and one of your notes. Then remove the test: it is a full copy of everything, and would carry on with any AI job that was running.

```sh
docker rm -f lore-test
docker volume rm lore-test
```

## Restore

This puts the database and config back as they were in one of Lore's own backups, on the same machine. If the machine or its disk is gone, unpack [a full copy](#move-to-another-machine) instead.

Make [a full copy](#keep-a-full-copy-somewhere-else) first, so that nothing you do next can lose anything. Then, with Lore stopped:

```sh
docker compose stop lore
docker compose run --rm lore list-backups
docker compose run --rm lore restore <backup-id>
```

To practise, run `docker compose run --rm lore backup practice` after the `stop`, restore the backup it names, and run `docker compose start lore`. Sign in afterwards, and check that a book opens and your notes are there.

A restore puts accounts back as they were too. It signs everyone out and withdraws open invite and reset links, a password changed since the backup is the old one again, and someone you disabled or made a member since may be active or an admin again. If none of that has changed since the backup, run `docker compose start lore`. Otherwise look at the accounts before readers can reach Lore again, by first opening it to this computer alone, on port 3001:

```sh
docker compose run --rm -p 127.0.0.1:3001:3000 -e LORE_PUBLIC_URL=http://localhost:3001 lore
```

Open `http://localhost:3001` and sign in with your password from the time of the backup. (For a rented server, run `ssh -L 3001:localhost:3001 <server>` on your own computer first.) Change your password if you have changed it since. Under **Admin**, **Users**, disable anyone who should not be there and correct roles. If someone's password was changed because another person knew it, disable that account until you can send them a reset link. Then press Ctrl+C, and run `docker compose start lore`.

Restore checks every hash in the backup's manifest, the book files it names and the database's integrity, takes a backup of the current state first, puts the backup in place, then migrates it if it is older than the image. It stops, changing nothing, if a book file the backup needs is missing. If the current database is damaged and will not open, restore moves it aside (to `lore.db.corrupt-<time>`, kept for inspection) and goes on. `list-backups` only reads the backup directory, so it is safe to run at any time.

## Move to another machine

Also how you recover on a new machine from a full copy.

1. On the old machine, make [a full copy](#keep-a-full-copy-somewhere-else), but do not start Lore there again.
2. On the new machine, put `lore-data.tgz` and `compose.yaml` in a new folder. Unpack the copy before Lore starts there for the first time:

   ```sh
   docker volume create lore-data
   docker run --rm -i -v lore-data:/data alpine tar xz -C /data < lore-data.tgz
   ```

3. If the address changes, change `LORE_PUBLIC_URL`. Then run `docker compose up -d`, sign in and open a book.
4. Delete `lore-data.tgz` from both machines once you have a copy where you keep them. Do not run both copies of Lore.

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
- allow request bodies a little larger than your upload limit, which is 209,715,200 bytes (200 MiB) unless you change it.

- replace any `X-Forwarded-For` a visitor sends, not add to it, unless it sits behind another proxy of yours.

Tell Lore which address the proxy's requests come from, in `LORE_SERVER__TRUSTED_PROXIES`, so it reads the real client address from `X-Forwarded-For` (used for the limits on wrong passwords, and logs). Name that one address, or a Docker network that only your proxies share. Don't name a range that readers' own devices are in, such as `192.168.0.0/16`: a device in it could pretend to be any address and get round the limits. Headers from any other address are ignored. If the setting is missing or wrong, Lore's log says so once and names the address to trust. `/0`, which would trust everyone, is refused.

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
        max_size 220MB
    }
}
```

Caddy sets the forwarded headers itself, and replaces any that a visitor sends.

### nginx

```
server {
    listen 443 ssl;
    server_name lore.example.org;
    # ssl_certificate and ssl_certificate_key as usual

    client_max_body_size 220m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

With nginx on the same machine and Lore in Docker, use the `compose.yaml` from [this computer only](#this-computer-only) with your address and `LORE_SERVER__TRUSTED_PROXIES: 172.30.90.1`: nginx's requests reach Lore from Docker's own end of that network. If Lore runs outside Docker, use `127.0.0.1`.

### Traefik

```yaml
services:
  lore:
    image: ghcr.io/sebstar2000/lore-reader:0.1.0
    restart: unless-stopped
    volumes: ["lore-data:/data"]
    networks: [proxy]
    read_only: true
    tmpfs: [/tmp]
    environment:
      LORE_PUBLIC_URL: "https://lore.example.org"
      LORE_SERVER__TRUSTED_PROXIES: "<subnet of the proxy network>"
    labels:
      - traefik.enable=true
      - traefik.docker.network=proxy
      - traefik.http.routers.lore.rule=Host(`lore.example.org`)
      - traefik.http.routers.lore.entrypoints=websecure
      - traefik.http.routers.lore.tls.certresolver=letsencrypt
      - traefik.http.services.lore.loadbalancer.server.port=3000
      - traefik.http.services.lore.loadbalancer.responseforwarding.flushinterval=-1
volumes:
  lore-data:
    name: lore-data
networks:
  proxy:
    external: true
```

`proxy`, `websecure` and `letsencrypt` stand for the Docker network Traefik shares with your services, its HTTPS entry point and its certificate resolver: use the names from your own Traefik setup. `docker network inspect proxy` shows the network's subnet. Every container on that network is trusted to say who is calling, so keep it to Traefik and the services behind it.

## Accounts and sign-in in detail

- Readers sign in with their username or email address, plus their password. Passwords are hashed with Argon2id. They must be 12 to 1,024 characters and not on a list of common passwords; there are no other rules.
- Browser sessions last 30 days without use, and at most 90 days (see the `sessions.*` options). Readers change their password, see where they are signed in and sign any of those out on their account page, opened from their name at the top.
- To choose the setup token yourself, set `LORE_SETUP_TOKEN` (at least 16 characters); Lore then does not print it.
- Admins change roles, disable accounts and make reset links under **Admin**, **Users**. Changes apply straight away. A disabled account cannot be given a reset link until it is turned back on.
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
