// SPDX-License-Identifier: AGPL-3.0-only
// The config reference, generated from the schema (SRV-12). `pnpm --filter @lore/server config:reference`
// rewrites server/docs/configuration.md; a test fails when the committed file is out of date.
import { configSchema, envName, type FieldSpec } from "./schema.ts";

function show(v: FieldSpec["default"]): string {
  if (v === undefined) return "(unset)";
  if (Array.isArray(v)) return v.length === 0 ? "`[]`" : "`" + JSON.stringify(v) + "`";
  return "`" + String(v) + "`";
}

export function configReference(): string {
  const lines = [
    "<!-- Generated from server/src/config/schema.ts by `pnpm --filter @lore/server config:reference`. Do not edit. -->",
    "",
    "# Configuration reference",
    "",
    "Lore reads its instance config once, at start: built-in defaults, then the file `/data/config/lore.toml`, then environment variables. Later sources win; an empty environment variable counts as unset. Change the config, then restart.",
    "",
    "In the file, a dotted key is a TOML table: `server.port` is `port` under `[server]`. In the environment, the key is upper-cased with the `LORE_` prefix, `_` between words and `__` between levels: `server.trustedProxies` is `LORE_SERVER__TRUSTED_PROXIES`. Lists are comma-separated in the environment. Unknown keys and unknown `LORE_` variables stop the server, so typos are caught.",
    "",
    "Options that admins change while Lore runs (users, policies, budgets, backup schedule and retention) are instance settings in the database, not config.",
    "",
    "| Key | Environment variable | Type | Default | Description |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const f of configSchema as readonly FieldSpec[]) {
    const type = f.oneOf ? f.oneOf.map((o) => "`" + o + "`").join(" or ") : f.type;
    const range =
      f.min !== undefined || f.max !== undefined
        ? ` (${f.min ?? ""}${f.max !== undefined ? ` to ${f.max}` : " or more"})`
        : "";
    const def = f.required ? "required" : show(f.default);
    const env = "`" + envName(f.key) + "`" + (f.secret ? ` or \`${envName(f.key)}_FILE\`` : "");
    lines.push(`| \`${f.key}\` | ${env} | ${type}${range} | ${def} | ${f.description.replace(/\|/g, "\\|")} |`);
  }
  lines.push("");
  return lines.join("\n");
}
