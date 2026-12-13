// SPDX-License-Identifier: AGPL-3.0-only
// The server package's programmatic entry points. The command line is src/cli.ts.
export const packageName = "@lore/server";
export { startApp, type App, type AppOptions } from "./app.ts";
export { openInstance, type Instance } from "./instance.ts";
export { loadConfig, type Config } from "./config/load.ts";
