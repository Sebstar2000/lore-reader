// SPDX-License-Identifier: AGPL-3.0-only
// The reading fonts' licence texts (D-ENG-4): every bundled family is under the SIL Open Font License 1.1,
// whose text must travel with the fonts. Bundled from the packages the fonts come from at build time, so the
// image needs no package files at run time; shown as plain text.
import atkinson from "@fontsource-variable/atkinson-hyperlegible-next/LICENSE?raw";
import lexend from "@fontsource-variable/lexend/LICENSE?raw";
import literata from "@fontsource-variable/literata/LICENSE?raw";
import sourceSerif from "@fontsource-variable/source-serif-4/LICENSE?raw";
import openDyslexic from "@fontsource/opendyslexic/LICENSE?raw";
import { FONT_FAMILIES, FONT_IDS } from "@lore/engine";
import type { PageServerLoad } from "./$types";

const texts: Record<string, string> = {
  "@fontsource-variable/literata": literata,
  "@fontsource-variable/source-serif-4": sourceSerif,
  "@fontsource-variable/atkinson-hyperlegible-next": atkinson,
  "@fontsource-variable/lexend": lexend,
  "@fontsource/opendyslexic": openDyslexic,
};

export const load: PageServerLoad = () => ({
  fonts: FONT_IDS.flatMap((id) => {
    const f = FONT_FAMILIES[id];
    return f.package ? [{ id, label: f.label, licence: texts[f.package] ?? "" }] : [];
  }),
});
