// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";

/** The server version, from server/package.json. */
export const serverVersion: string = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
).version;

/** The API versions this server serves (SRV-58). */
export const apiVersions = { min: 1, max: 1 } as const;

/** The oldest native client version this server supports (SRV-58). No native client exists yet. */
export const minimumClientVersion = "0.0.0";
