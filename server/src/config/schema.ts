// SPDX-License-Identifier: AGPL-3.0-only
// The typed instance config schema (SRV-10, SRV-12). Every boot-level option is declared here, once.
// The config reference in server/docs/configuration.md is generated from this table, and a test
// fails if server code reads a config key or LORE_ environment variable not declared here.

export type FieldType = "string" | "integer" | "boolean" | "string[]";

export interface FieldSpec {
  /** Dotted key, as written in lore.toml (`server.port` is `port` under `[server]`). */
  key: string;
  type: FieldType;
  description: string;
  /** Default value; `undefined` means the option is unset unless given. */
  default?: string | number | boolean | string[];
  /** Must be given (by file or environment). */
  required?: boolean;
  /** Secret: may also come from `<ENV>_FILE`, and is redacted in every summary. */
  secret?: boolean;
  /** Allowed values, for strings. */
  oneOf?: readonly string[];
  /** Inclusive range, for integers. */
  min?: number;
  max?: number;
}

export const configSchema = [
  {
    key: "publicUrl",
    type: "string",
    required: true,
    description:
      "The URL readers use to reach this instance, for example `https://lore.example.org`. Must be `https` unless the host is loopback or `allowInsecureHttp` is set. Lore is served at the root of the host only.",
  },
  {
    key: "allowInsecureHttp",
    type: "boolean",
    default: false,
    description:
      "Allow an `http` public URL on a non-loopback host, for example on a trusted home network. Cookies are then sent without the `Secure` flag.",
  },
  { key: "server.host", type: "string", default: "0.0.0.0", description: "Address the HTTP server listens on." },
  {
    key: "server.port",
    type: "integer",
    default: 3000,
    min: 0,
    max: 65535,
    description: "Port the HTTP server listens on (0 picks a free port).",
  },
  {
    key: "server.trustedProxies",
    type: "string[]",
    default: [],
    description:
      "Reverse proxies whose `X-Forwarded-For` header is trusted for the client address, as IP addresses or CIDR ranges. Forwarded headers from any other peer are ignored. The scheme and host always come from `publicUrl`.",
  },
  {
    key: "server.maxBodyBytes",
    type: "integer",
    default: 1_048_576,
    min: 1024,
    description:
      "Largest JSON request body, in bytes. Larger bodies are refused before they are read. Upload routes set their own limits.",
  },
  {
    key: "server.shutdownGraceSeconds",
    type: "integer",
    default: 10,
    min: 1,
    max: 600,
    description: "How long a graceful shutdown (SIGTERM) may take before the process exits anyway.",
  },
  {
    key: "paths.data",
    type: "string",
    default: "/data",
    description: "The data directory: database, books, audio, backups and config.",
  },
  {
    key: "paths.backups",
    type: "string",
    description:
      "Where backups are written. Defaults to `<paths.data>/backups`. Point it at another disk so a disk failure does not take the backups with it.",
  },
  {
    key: "paths.instanceKeyFile",
    type: "string",
    description:
      "The instance key file that encrypts stored secrets. Defaults to `<paths.data>/config/instance.key`. It is never included in backups: keep a copy somewhere safe.",
  },
  {
    key: "log.level",
    type: "string",
    default: "info",
    oneOf: ["debug", "info", "warn", "error"],
    description: "Lowest log level written to stdout.",
  },
  {
    key: "rateLimit.perAddressPerMinute",
    type: "integer",
    default: 600,
    min: 1,
    description: "Requests per minute allowed from one client address before 429 responses.",
  },
  {
    key: "rateLimit.perUserPerMinute",
    type: "integer",
    default: 600,
    min: 1,
    description: "Requests per minute allowed for one signed-in user before 429 responses.",
  },
  {
    key: "setupToken",
    type: "string",
    secret: true,
    description:
      "The first-run setup token, if you want to choose it. Without it, Lore generates one at each start while no admin exists and prints the setup URL in its log. Ignored once setup is complete.",
  },
  {
    key: "sessions.cookieIdleDays",
    type: "integer",
    default: 30,
    min: 1,
    max: 400,
    description: "A browser session ends after this many days without use.",
  },
  {
    key: "sessions.cookieMaxDays",
    type: "integer",
    default: 90,
    min: 1,
    max: 400,
    description: "A browser session ends this many days after sign-in, however often it is used.",
  },
  {
    key: "sessions.deviceIdleDays",
    type: "integer",
    default: 180,
    min: 1,
    max: 1000,
    description: "A device session (native apps) ends after this many days without use. Longer, for offline reading.",
  },
  {
    key: "sessions.deviceMaxDays",
    type: "integer",
    default: 365,
    min: 1,
    max: 1000,
    description: "A device session ends this many days after sign-in, however often it is used.",
  },
  {
    key: "library.maxUploadBytes",
    type: "integer",
    default: 209_715_200,
    min: 1024,
    description:
      "Largest book file that can be uploaded, in bytes (LIB-6). Larger uploads are refused before they are read.",
  },
  {
    key: "library.maxUnpackedBytes",
    type: "integer",
    default: 1_073_741_824,
    min: 1024,
    description: "Most bytes an uploaded archive (EPUB) may unpack to, all entries together.",
  },
  {
    key: "library.maxArchiveEntries",
    type: "integer",
    default: 10_000,
    min: 10,
    description: "Most entries an uploaded archive may contain.",
  },
  {
    key: "library.maxCompressionRatio",
    type: "integer",
    default: 200,
    min: 10,
    description:
      "Largest unpacked-to-packed size ratio for one archive entry over 1 MiB; higher looks like an archive bomb.",
  },
  {
    key: "library.maxImagePixels",
    type: "integer",
    default: 40_000_000,
    min: 1,
    description: "Largest image in a book, in pixels. Larger images are dropped with a warning.",
  },
  {
    key: "library.conversionTimeoutSeconds",
    type: "integer",
    default: 300,
    min: 1,
    max: 3600,
    description: "How long converting one uploaded book may take before it is stopped and the import fails.",
  },
  {
    key: "library.importExpiryDays",
    type: "integer",
    default: 7,
    min: 1,
    max: 365,
    description: "Unconfirmed imports expire after this many days and their files are removed (LIB-27).",
  },
  {
    key: "sync.tombstoneRetentionDays",
    type: "integer",
    default: 365,
    min: 1,
    max: 3650,
    description:
      "Deleted synced records are kept as tombstones this many days, then purged. A device that has not synced for longer starts again from a full pull (SO1).",
  },
  {
    key: "sync.frontierToleranceChars",
    type: "integer",
    default: 1500,
    min: 0,
    max: 20000,
    description:
      'About one screen of text, in characters: a reading span that starts within this distance past the frontier still advances it, and a jump further than this past it asks "Mark as read up to here?" (SO2).',
  },
  {
    key: "context.traceRetentionDays",
    type: "integer",
    default: 7,
    min: 1,
    max: 90,
    description:
      "Context traces (what a voice was given for an answer) are kept this many days, then deleted (BND-44).",
  },
  {
    key: "context.traceFullText",
    type: "boolean",
    default: false,
    description:
      "Development only: keep the full text of every context trace (book text and the reader's words), not only for readers who turn tracing on. Leave off on a household instance (BND-44, P2).",
  },
  {
    key: "conversation.turnsPerMinute",
    type: "integer",
    default: 6,
    min: 1,
    max: 600,
    description: "Most conversation turns one reader may send in a minute (CONV-43).",
  },
  {
    key: "conversation.turnsPerHour",
    type: "integer",
    default: 120,
    min: 1,
    max: 10000,
    description: "Most conversation turns one reader may send in an hour (CONV-43).",
  },
  {
    key: "conversation.maxInputChars",
    type: "integer",
    default: 4000,
    min: 100,
    max: 50000,
    description: "Longest message a reader may send to a voice, in characters (CONV-45).",
  },
  {
    key: "conversation.wholeText",
    type: "integer",
    default: 16000,
    min: 0,
    max: 1000000,
    description:
      "When everything a voice may use of the book comes to at most this many tokens, all of it is sent with each question; otherwise a selection of about 16,000 is. A higher number, such as 64000, gives fuller answers and suits AI hosts that charge little for repeated text. 0 always sends a selection (BND-37).",
  },
  {
    key: "conversation.maxParticipants",
    type: "integer",
    default: 2,
    min: 1,
    max: 8,
    description: "Most voices in one conversation (CONV-45).",
  },
  {
    key: "activity.retentionDays",
    type: "integer",
    default: 365,
    min: 1,
    max: 3650,
    description: "Reading sessions and activity log entries are kept this many days (SRV-39a).",
  },
  {
    key: "importers.gutenbergCatalogUrl",
    type: "string",
    default: "https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv.gz",
    description:
      "Where the Project Gutenberg importer downloads the source's offline catalogue (CSV, optionally gzipped), when an admin refreshes it (LIB-57). The default is the source's own feed, which its robot policy allows.",
  },
  {
    key: "importers.gutenbergMirrorUrl",
    type: "string",
    default: "https://gutenberg.pglaf.org/",
    description:
      "The Project Gutenberg mirror the importer fetches books and their catalogue records from (`cache/epub/<id>/`). Use an official mirror from the source's mirror list; the default is the source's own high-speed mirror.",
  },
  {
    key: "ai.modelsDir",
    type: "string",
    description:
      "Where the bundled embedding model is installed (`node tools/models/fetch.ts` puts it there). Defaults to the `models` directory beside the server; the image ships it at `/app/models`.",
  },
  {
    key: "ai.embedThreads",
    type: "integer",
    default: 0,
    min: 0,
    max: 64,
    description:
      "Threads the bundled embedding model uses. 0 picks one less than the processor count, at most 4, so reading stays responsive while books are indexed.",
  },
  {
    key: "ai.callRecordRetentionDays",
    type: "integer",
    default: 90,
    min: 1,
    max: 3650,
    description:
      "Provider call records older than this are folded into daily totals and deleted (AI-25). Records never hold prompts or answers.",
  },
  {
    key: "ingestion.autoTier",
    type: "string",
    default: "searchable",
    oneOf: ["readable", "searchable", "full"],
    description:
      "The highest tier a book reaches without an admin starting it (ING-11): `readable` (text only), `searchable` (passages embedded, free with the bundled model) or `full` (knowledge extraction, from M15). Runs that cost money still wait for approval.",
  },
  {
    key: "ingestion.autoApproveMaxCents",
    type: "integer",
    default: 0,
    min: 0,
    description:
      "Knowledge runs whose high estimate is at most this many cents (hundredths of the budget currency) start without an admin approving them (ING-9). Runs with unknown prices always wait. `0` means every paid run waits for approval.",
  },
  {
    key: "ingestion.leaseSeconds",
    type: "integer",
    default: 60,
    min: 10,
    max: 3600,
    description:
      "How long a worker holds a job between heartbeats. A job whose lease runs out (a crashed worker) goes back to the queue and resumes from its last finished step (ING-2).",
  },
  {
    key: "ingestion.maxStepAttempts",
    type: "integer",
    default: 3,
    min: 1,
    max: 20,
    description: "How many times one step of a knowledge job may fail before the whole job is marked failed.",
  },
  {
    key: "ingestion.runner",
    type: "boolean",
    default: true,
    description:
      "Run ingestion jobs in this process. Turn off only on an instance whose jobs are run by an outside worker; jobs then wait in the queue.",
  },
  {
    key: "ingestion.supersededRetentionDays",
    type: "integer",
    default: 7,
    min: 0,
    max: 365,
    description:
      "Days the rows of a replaced knowledge run are kept before the daily purge removes them (a backup is taken first).",
  },
  {
    key: "dev.agentLogin",
    type: "boolean",
    default: false,
    description:
      "Development only: enable the dev-agent sign-in for local testing. It works only outside production mode, with a loopback public URL, from a loopback address, with `dev.agentToken`. Never set this on a real instance.",
  },
  {
    key: "dev.agentToken",
    type: "string",
    secret: true,
    description: "Development only: the token the dev-agent sign-in requires, at least 32 characters.",
  },
  {
    key: "source.url",
    type: "string",
    default: "https://github.com/Sebstar2000/lore-reader",
    description:
      "Where the source code of the version this instance runs is published. Every page links to it (AGPL-3.0 section 13). If you run a modified version, publish your changes and point this at them. With `source.revision` set, links on github.com, gitlab.com and codeberg.org go to `<url>/tree/<revision>`; for another host, put `{revision}` in the URL where the revision belongs.",
  },
  {
    key: "source.revision",
    type: "string",
    description:
      "The source revision (commit) this instance runs. Images built with `--build-arg SOURCE_REVISION=$(git rev-parse HEAD)` set it; the source link then points at that exact revision.",
  },
  {
    key: "oidc.redirectUri",
    type: "string",
    description:
      "Override for the OIDC redirect URI. It is derived as `<publicUrl>/auth/oidc/callback`; if you set it, it must match.",
  },
] as const satisfies readonly FieldSpec[];

export type ConfigKey = (typeof configSchema)[number]["key"];

/** `server.trustedProxies` -> `LORE_SERVER__TRUSTED_PROXIES`. */
export function envName(key: string): string {
  return (
    "LORE_" +
    key
      .split(".")
      .map((part) => part.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase())
      .join("__")
  );
}

/** Every environment variable the schema declares, including `_FILE` forms of secrets. */
export function declaredEnvNames(): string[] {
  return configSchema.flatMap((f: FieldSpec) =>
    f.secret ? [envName(f.key), envName(f.key) + "_FILE"] : [envName(f.key)],
  );
}
