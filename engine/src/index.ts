// SPDX-License-Identifier: MPL-2.0
// Lore's reading engine (spec/areas/reading-engine.md). Hosts use only this API (ENG-1).
export const packageName = "@lore/engine";
export { BRIDGE_EVENTS, BRIDGE_OPERATIONS, BRIDGE_VERSION, connectEngine, serveEngine } from "./bridge.ts";
export type { BridgePort, Envelope, HostInfo } from "./bridge.ts";
export { createEngine, DEFAULT_STRINGS, ENGINE_VERSION, InProcessEngine } from "./engine.ts";
export type { EngineOptions } from "./engine.ts";
export { DEFAULT_HINTS } from "./hints.ts";
export { FONT_FAMILIES, FONT_IDS, fontKey, fontStack } from "./fonts.ts";
export type { FontFaceSpec, FontFamilySpec, FontId } from "./fonts.ts";
export { DEFAULT_PREFERENCES, FONT_SIZE_PX, FONT_SIZE_STEPS, THEME_IDS } from "./preferences.ts";
export type { ResolvedPreferences } from "./preferences.ts";
export { STYLE_TOKENS } from "./styles.ts";
export type { StyleToken } from "./styles.ts";
export * from "./types.ts";
export { contrastRatio } from "./contrast.ts";
