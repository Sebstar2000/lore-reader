// SPDX-License-Identifier: MPL-2.0
// The engine's font catalogue (ENG-28, D-ENG-4). Five bundled families, all SIL OFL-1.1, shipped as the
// WOFF2 files their Fontsource packages carry, unmodified (OpenDyslexic declares a Reserved Font Name, so
// its files are never subset or converted here). The engine has no network access (ENG-2): a host loader
// returns each file's bytes (or a URL on a host-controlled scheme) and the engine adds the faces to its
// frame when a family is first chosen, so large faces load on first use.

/** Font preference values (ENG-25). The system stacks need no files. */
export const FONT_IDS = [
  "literata",
  "source-serif",
  "atkinson",
  "lexend",
  "opendyslexic",
  "system-serif",
  "system-sans",
] as const;

export type FontId = (typeof FONT_IDS)[number];

export interface FontFaceSpec {
  /** The file's path inside its package, which is what `loadFont` receives. */
  file: string;
  style: "normal" | "italic";
  /** A CSS font-weight value or range ("200 900" for a variable face). */
  weight: string;
  unicodeRange?: string;
}

export interface FontFamilySpec {
  id: FontId;
  /** The name readers see, which hosts render in the family's own face. */
  label: string;
  /** The CSS family name the engine registers; prefixed so a system font of the same name never wins. */
  family: string;
  fallback: string;
  /** npm package holding the files and the family's OFL text; null for system stacks. */
  package: string | null;
  licence: "OFL-1.1" | null;
  faces: FontFaceSpec[];
}

const SERIF = 'Georgia, "Iowan Old Style", "Times New Roman", serif';
const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

// Fontsource's subset ranges (identical across its packages).
const LATIN =
  "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const LATIN_EXT =
  "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";

/** The faces of a Fontsource variable package: latin and latin-ext, upright and (if it has one) italic. */
function variable(name: string, weight: string, italic: boolean): FontFaceSpec[] {
  const styles: ("normal" | "italic")[] = italic ? ["normal", "italic"] : ["normal"];
  return styles.flatMap((style) => [
    { file: `files/${name}-latin-wght-${style}.woff2`, style, weight, unicodeRange: LATIN },
    { file: `files/${name}-latin-ext-wght-${style}.woff2`, style, weight, unicodeRange: LATIN_EXT },
  ]);
}

export const FONT_FAMILIES: Record<FontId, FontFamilySpec> = {
  literata: {
    id: "literata",
    label: "Literata",
    family: "Lore Literata",
    fallback: SERIF,
    package: "@fontsource-variable/literata",
    licence: "OFL-1.1",
    faces: variable("literata", "200 900", true),
  },
  "source-serif": {
    id: "source-serif",
    label: "Source Serif 4",
    family: "Lore Source Serif 4",
    fallback: SERIF,
    package: "@fontsource-variable/source-serif-4",
    licence: "OFL-1.1",
    faces: variable("source-serif-4", "200 900", true),
  },
  atkinson: {
    id: "atkinson",
    label: "Atkinson Hyperlegible Next",
    family: "Lore Atkinson Hyperlegible Next",
    fallback: SANS,
    package: "@fontsource-variable/atkinson-hyperlegible-next",
    licence: "OFL-1.1",
    faces: variable("atkinson-hyperlegible-next", "200 800", true),
  },
  lexend: {
    id: "lexend",
    label: "Lexend",
    family: "Lore Lexend",
    fallback: SANS,
    package: "@fontsource-variable/lexend",
    licence: "OFL-1.1",
    faces: variable("lexend", "100 900", false),
  },
  opendyslexic: {
    id: "opendyslexic",
    label: "OpenDyslexic",
    family: "OpenDyslexic",
    fallback: SANS,
    package: "@fontsource/opendyslexic",
    licence: "OFL-1.1",
    faces: (["normal", "italic"] as const).flatMap((style) =>
      (["400", "700"] as const).map((weight) => ({
        file: `files/opendyslexic-latin-${weight}-${style}.woff2`,
        style,
        weight,
        unicodeRange: LATIN,
      })),
    ),
  },
  "system-serif": {
    id: "system-serif",
    label: "System serif",
    family: "",
    fallback: SERIF,
    package: null,
    licence: null,
    faces: [],
  },
  "system-sans": {
    id: "system-sans",
    label: "System sans",
    family: "",
    fallback: SANS,
    package: null,
    licence: null,
    faces: [],
  },
};

/** The CSS font-family value for a font preference. */
export function fontStack(id: FontId): string {
  const f = FONT_FAMILIES[id];
  return f.family ? `"${f.family}", ${f.fallback}` : f.fallback;
}

/** A face's key for `loadFont`: package and file, so one loader serves every family. */
export function fontKey(f: FontFamilySpec, face: FontFaceSpec): string {
  return `${f.package}/${face.file}`;
}
