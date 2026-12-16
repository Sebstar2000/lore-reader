// SPDX-License-Identifier: AGPL-3.0-only
// The bundled reading fonts (ENG-28) as files the web app serves from its own origin (WEB-5). Vite fingerprints
// each one; nothing is downloaded until a reader picks the family (WEB-53). Keys match the engine's catalogue.
import f0 from "@fontsource-variable/literata/files/literata-latin-wght-normal.woff2?url";
import f1 from "@fontsource-variable/literata/files/literata-latin-ext-wght-normal.woff2?url";
import f2 from "@fontsource-variable/literata/files/literata-latin-wght-italic.woff2?url";
import f3 from "@fontsource-variable/literata/files/literata-latin-ext-wght-italic.woff2?url";
import f4 from "@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-normal.woff2?url";
import f5 from "@fontsource-variable/source-serif-4/files/source-serif-4-latin-ext-wght-normal.woff2?url";
import f6 from "@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-italic.woff2?url";
import f7 from "@fontsource-variable/source-serif-4/files/source-serif-4-latin-ext-wght-italic.woff2?url";
import f8 from "@fontsource-variable/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-wght-normal.woff2?url";
import f9 from "@fontsource-variable/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-ext-wght-normal.woff2?url";
import f10 from "@fontsource-variable/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-wght-italic.woff2?url";
import f11 from "@fontsource-variable/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-ext-wght-italic.woff2?url";
import f12 from "@fontsource-variable/lexend/files/lexend-latin-wght-normal.woff2?url";
import f13 from "@fontsource-variable/lexend/files/lexend-latin-ext-wght-normal.woff2?url";
import f14 from "@fontsource/opendyslexic/files/opendyslexic-latin-400-normal.woff2?url";
import f15 from "@fontsource/opendyslexic/files/opendyslexic-latin-700-normal.woff2?url";
import f16 from "@fontsource/opendyslexic/files/opendyslexic-latin-400-italic.woff2?url";
import f17 from "@fontsource/opendyslexic/files/opendyslexic-latin-700-italic.woff2?url";

export const FONT_URLS: Record<string, string> = {
  "@fontsource-variable/literata/files/literata-latin-wght-normal.woff2": f0,
  "@fontsource-variable/literata/files/literata-latin-ext-wght-normal.woff2": f1,
  "@fontsource-variable/literata/files/literata-latin-wght-italic.woff2": f2,
  "@fontsource-variable/literata/files/literata-latin-ext-wght-italic.woff2": f3,
  "@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-normal.woff2": f4,
  "@fontsource-variable/source-serif-4/files/source-serif-4-latin-ext-wght-normal.woff2": f5,
  "@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-italic.woff2": f6,
  "@fontsource-variable/source-serif-4/files/source-serif-4-latin-ext-wght-italic.woff2": f7,
  "@fontsource-variable/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-wght-normal.woff2": f8,
  "@fontsource-variable/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-ext-wght-normal.woff2": f9,
  "@fontsource-variable/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-wght-italic.woff2": f10,
  "@fontsource-variable/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-ext-wght-italic.woff2": f11,
  "@fontsource-variable/lexend/files/lexend-latin-wght-normal.woff2": f12,
  "@fontsource-variable/lexend/files/lexend-latin-ext-wght-normal.woff2": f13,
  "@fontsource/opendyslexic/files/opendyslexic-latin-400-normal.woff2": f14,
  "@fontsource/opendyslexic/files/opendyslexic-latin-700-normal.woff2": f15,
  "@fontsource/opendyslexic/files/opendyslexic-latin-400-italic.woff2": f16,
  "@fontsource/opendyslexic/files/opendyslexic-latin-700-italic.woff2": f17,
};
