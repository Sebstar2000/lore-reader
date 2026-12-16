// SPDX-License-Identifier: MPL-2.0
// The engine's stylesheet: themes as custom properties, decoration style tokens resolved per theme
// (ENG-30), and the layout of every block type (ENG-6 to ENG-12). Generated text in CSS (ornaments,
// brackets) uses the `content: "x" / ""` form so assistive technology does not read it.

/** Decoration style tokens (ENG-30). Hosts name these; the engine resolves them per theme. */
export const STYLE_TOKENS = [
  "yellow",
  "green",
  "blue",
  "pink",
  "purple",
  "orange",
  "underline",
  "read-along-word",
  "read-along-sentence",
  "search-hit",
  "search-current",
  "citation",
  "marker",
] as const;

export type StyleToken = (typeof STYLE_TOKENS)[number];

export function isStyleToken(s: string): s is StyleToken {
  return (STYLE_TOKENS as readonly string[]).includes(s);
}

interface ThemeColours {
  bg: string;
  fg: string;
  muted: string;
  link: string;
  /** Background and underline colour per token; "transparent" for none. */
  tokens: Record<StyleToken, [string, string]>;
}

const lightTokens: ThemeColours["tokens"] = {
  yellow: ["#fde68a", "transparent"],
  green: ["#bbf7d0", "transparent"],
  blue: ["#bfdbfe", "transparent"],
  pink: ["#fbcfe8", "transparent"],
  purple: ["#ddd6fe", "transparent"],
  orange: ["#fed7aa", "transparent"],
  underline: ["transparent", "#b45309"],
  "read-along-word": ["#fcd34d", "transparent"],
  "read-along-sentence": ["#fef3c7", "transparent"],
  "search-hit": ["#e9d5ff", "transparent"],
  "search-current": ["#c4b5fd", "#5b21b6"],
  citation: ["#bae6fd", "transparent"],
  marker: ["#92400e", "transparent"],
};

const darkTokens: ThemeColours["tokens"] = {
  yellow: ["#6b5a14", "transparent"],
  green: ["#1f5135", "transparent"],
  blue: ["#1e3a66", "transparent"],
  pink: ["#6b2147", "transparent"],
  purple: ["#44337a", "transparent"],
  orange: ["#7a3f12", "transparent"],
  underline: ["transparent", "#f59e0b"],
  "read-along-word": ["#5e4e0c", "transparent"],
  "read-along-sentence": ["#3d3418", "transparent"],
  "search-hit": ["#4c2a6e", "transparent"],
  "search-current": ["#6d28d9", "#ddd6fe"],
  citation: ["#164e63", "transparent"],
  marker: ["#fbbf24", "transparent"],
};

/** High contrast: read-along and search stay distinguishable without colour (underlines, ENG-44). */
const contrast = (fg: string, base: ThemeColours["tokens"]): ThemeColours["tokens"] => ({
  ...base,
  "read-along-word": [base["read-along-word"][0], fg],
  "read-along-sentence": ["transparent", fg],
  "search-hit": [base["search-hit"][0], fg],
  "search-current": [base["search-current"][0], fg],
  citation: [base.citation[0], fg],
});

export const THEMES: Record<Exclude<import("./types.ts").Theme, "system">, ThemeColours> = {
  light: { bg: "#fbf8f1", fg: "#1c1b19", muted: "#5c564c", link: "#1d4ed8", tokens: lightTokens },
  sepia: { bg: "#f3e9d2", fg: "#2b2216", muted: "#5e4b30", link: "#1e40af", tokens: lightTokens },
  dark: { bg: "#1c1c1e", fg: "#e7e2d8", muted: "#a8a196", link: "#93c5fd", tokens: darkTokens },
  black: { bg: "#000000", fg: "#d8d3c8", muted: "#9b958a", link: "#93c5fd", tokens: darkTokens },
  "contrast-light": {
    bg: "#ffffff",
    fg: "#000000",
    muted: "#1f1f1f",
    link: "#0000c0",
    tokens: contrast("#000000", lightTokens),
  },
  "contrast-dark": {
    bg: "#000000",
    fg: "#ffffff",
    muted: "#e5e5e5",
    link: "#9fd0ff",
    tokens: contrast("#ffffff", darkTokens),
  },
};

function themeVars(t: ThemeColours): string {
  const tokens = Object.entries(t.tokens)
    .map(([k, [bg, ul]]) => `--lore-tok-${k}-bg:${bg};--lore-tok-${k}-ul:${ul};`)
    .join("");
  return `--lore-bg:${t.bg};--lore-fg:${t.fg};--lore-muted:${t.muted};--lore-link:${t.link};${tokens}`;
}

export function themeCss(): string {
  const named = Object.entries(THEMES)
    .map(([name, t]) => `:root[data-lore-theme="${name}"]{${themeVars(t)}}`)
    .join("\n");
  return `${named}
:root[data-lore-theme="system"]{${themeVars(THEMES.light)}}
@media (prefers-color-scheme: dark){:root[data-lore-theme="system"]{${themeVars(THEMES.dark)}}}
@media (prefers-color-scheme: dark) and (prefers-contrast: more){:root[data-lore-theme="system"]{${themeVars(THEMES["contrast-dark"])}}}
@media (prefers-color-scheme: light) and (prefers-contrast: more){:root[data-lore-theme="system"]{${themeVars(THEMES["contrast-light"])}}}`;
}

/** A `::highlight()` rule for one painted (group, token) pair (CSS Custom Highlight API painter). */
export function highlightRule(name: string, token: StyleToken): string {
  return `::highlight(${name}){background-color:var(--lore-tok-${token}-bg);text-decoration-line:underline;text-decoration-color:var(--lore-tok-${token}-ul);text-decoration-thickness:2px;text-underline-offset:3px;}`;
}

export const BASE_CSS = `
html{background:var(--lore-bg);color:var(--lore-fg);-webkit-text-size-adjust:100%;text-size-adjust:100%;}
body{margin:0;}
.lore-root{--lore-m:32px;--lore-cols:1;--lore-measure:34em;position:relative;box-sizing:border-box;container-type:inline-size;}
.lore-content{position:relative;z-index:1;font-family:var(--lore-font,Georgia,serif);font-size:var(--lore-size,18px);font-weight:var(--lore-weight,400);line-height:var(--lore-line,1.55);letter-spacing:var(--lore-letter,0);word-spacing:var(--lore-word,0);text-align:var(--lore-align,start);hyphens:var(--lore-hyphens,manual);-webkit-hyphens:var(--lore-hyphens,manual);overflow-wrap:break-word;}
.lore-content :is(b,strong){font-weight:var(--lore-strong,700);}
.lore-overlay{position:absolute;inset:0;z-index:0;pointer-events:none;}
.lore-overlay div{position:absolute;border-radius:2px;}
.lore-margin{position:absolute;inset:0;z-index:2;pointer-events:none;}
.lore-margin button{position:absolute;pointer-events:auto;width:1.5rem;height:1.5rem;padding:0;border:0;border-radius:50%;background:var(--lore-tok-marker-bg);color:var(--lore-fg);font:inherit;font-size:.75rem;line-height:1.5rem;cursor:pointer;}
.lore-margin button.lore-marker-dark{color:var(--lore-bg);}
:root.lore-scroll .lore-root,:root:not(.lore-paged) .lore-root{max-width:calc(var(--lore-measure) + 2 * var(--lore-m));margin:0 auto;padding:2rem var(--lore-m) 4rem;}
:root{overflow-anchor:none;} /* scroll mode keeps its own anchor (keepWindow); browser anchoring would apply it twice */
:root.lore-paged,:root.lore-paged body{height:100%;overflow:hidden;}
:root.lore-paged .lore-root{height:100%;padding:1.25rem var(--lore-m);will-change:transform;}
:root.lore-paged .lore-content{height:100%;column-count:var(--lore-cols);column-gap:calc(2 * var(--lore-m));column-fill:auto;}
:root.lore-paged .lore-figure-image img{max-height:max(8rem, calc(var(--lore-page-h,100vh) - 7rem));}
:root.lore-images-hidden .lore-figure-image{display:none;}
:root::after{content:"";position:fixed;inset:0;pointer-events:none;z-index:5;background:rgb(255 140 40);opacity:var(--lore-warmth,0);mix-blend-mode:multiply;}
.lore-section{margin:0 0 3em;}
.lore-content p{margin:0 0 var(--lore-block-gap,0);text-indent:var(--lore-indent-first,1.5em);}
.lore-content :is(h1,h2,h3,h4,h5,h6)+p,.lore-content .lore-separator+p,.lore-content blockquote+p,.lore-content figure+p,.lore-content p:first-child{text-indent:0;}
.lore-content :is(h1,h2,h3,h4,h5,h6){font-weight:600;line-height:1.25;margin:1.5em 0 1em;break-after:avoid;break-inside:avoid;text-wrap:balance;text-align:start;hyphens:manual;}
.lore-content h2{font-size:1.5em;}.lore-content h3{font-size:1.3em;}.lore-content :is(h4,h5,h6){font-size:1.1em;}
.lore-content blockquote{margin:1em 1.5em;}
.lore-content a{color:var(--lore-link);}
.lore-content a.lore-noteref{font-size:.75em;vertical-align:super;line-height:0;text-decoration:none;padding:0 .1em;}
.lore-smallcaps{font-variant:small-caps;}
.lore-pagebreak{display:inline;}
.lore-separator{text-align:center;margin:1.2em 0;break-inside:avoid;}
.lore-separator::before{content:"\\2042" / "";color:var(--lore-muted);font-size:1.1em;letter-spacing:.3em;}
.lore-unit-start{break-before:column;}
.lore-stanza{margin:0 0 1em;}
.lore-stanza-keep{break-inside:avoid;}
.lore-line-numbers .lore-stanza{margin-left:2.5em;}
.lore-line{text-align:start;position:relative;padding-left:calc(2em + var(--lore-indent,0) * 1.5em);text-indent:-2em;margin:0;break-inside:avoid;}
.lore-line-continued{padding-left:calc(2em + var(--lore-step,0px));}
.lore-line-number{position:absolute;right:calc(100% + .75em);top:0;text-indent:0;font-size:.75em;color:var(--lore-muted);font-variant-numeric:tabular-nums;}
.lore-speech{margin:0 0 .8em;}
.lore-content .lore-speaker{font-variant:small-caps;letter-spacing:.04em;text-indent:0;margin:0;break-after:avoid;break-inside:avoid;}
.lore-content .lore-stage{font-style:italic;text-indent:0;margin:.4em 0;color:var(--lore-muted);}
.lore-stage-bracketed .lore-content .lore-stage{font-style:normal;}
.lore-stage-bracketed .lore-content .lore-stage::before{content:"[" / "";}
.lore-stage-bracketed .lore-content .lore-stage::after{content:"]" / "";}
.lore-script-hanging .lore-speech{display:grid;grid-template-columns:8em 1fr;column-gap:1em;}
.lore-script-hanging .lore-speech>.lore-speaker{grid-column:1;}
.lore-script-hanging .lore-speech>:not(.lore-speaker){grid-column:2;}
@container (min-width: 34em){
.lore-script-auto .lore-speech{display:grid;grid-template-columns:8em 1fr;column-gap:1em;}
.lore-script-auto .lore-speech>.lore-speaker{grid-column:1;}
.lore-script-auto .lore-speech>:not(.lore-speaker){grid-column:2;}
}
.lore-content figure{margin:1.2em 0;text-align:center;break-inside:avoid;}
.lore-figure-image{display:block;margin:0 auto;padding:0;border:0;background:none;cursor:zoom-in;max-width:100%;}
.lore-figure-image img{display:block;max-width:100%;max-height:80vh;height:auto;}
.lore-figure-alt{display:block;padding:1em;border:1px dashed var(--lore-muted);font-style:italic;}
.lore-content figcaption{font-size:.9em;color:var(--lore-muted);margin-top:.5em;}
.lore-content table{border-collapse:collapse;margin:1em 0;display:block;overflow-x:auto;max-width:100%;}
.lore-content :is(td,th){border:1px solid var(--lore-muted);padding:.25em .5em;vertical-align:top;text-indent:0;}
.lore-note{font-size:.9em;margin:.6em 0;}
.lore-popover{position:absolute;z-index:3;box-sizing:border-box;max-width:min(28em,calc(100vw - 16px));overflow-y:auto;padding:1em 1.2em;background:var(--lore-bg);color:var(--lore-fg);border:1px solid var(--lore-muted);border-radius:6px;box-shadow:0 4px 18px rgb(0 0 0 / .25);font-family:var(--lore-font,Georgia,serif);font-size:calc(var(--lore-size,18px) * .9);line-height:1.5;}
.lore-popover-actions{display:flex;gap:.5em;justify-content:flex-end;margin-top:.8em;}
.lore-popover button,.lore-zoom button{font:inherit;font-size:max(.85rem,.8em);min-height:24px;padding:.3em .8em;border:1px solid var(--lore-muted);border-radius:4px;background:var(--lore-bg);color:var(--lore-fg);cursor:pointer;}
.lore-zoom{position:fixed;inset:0;z-index:4;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1em;background:var(--lore-bg);padding:1em;}
.lore-zoom img{max-width:100%;max-height:85vh;object-fit:contain;}
:focus-visible{outline:2px solid var(--lore-link);outline-offset:2px;}
@media (prefers-reduced-motion: reduce){*{scroll-behavior:auto !important;transition:none !important;animation:none !important;}}
@media (forced-colors: active){.lore-overlay div{background:none !important;box-shadow:none !important;outline:2px solid Highlight;}.lore-margin button{forced-color-adjust:none;background:ButtonText !important;color:ButtonFace !important;}}
`;
