<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Text and display settings (WEB-20, ENG-25): named steps, never free sliders, each font named in its own
     face, presets and reset. The book's text behind the panel is the live preview: every change reflows it
     at once and keeps the reading position. -->
<script lang="ts">
  import { onMount } from "svelte";
  import { FONT_FAMILIES, FONT_IDS, FONT_SIZE_STEPS, fontKey, fontStack, THEME_IDS } from "@lore/engine";
  import { messages } from "#lib/messages.ts";
  import { FONT_URLS } from "./font-files.ts";
  import { PRESETS, type PresetId, presetPreferences, type ReaderPreferences } from "./prefs.ts";

  interface Props {
    prefs: ReaderPreferences;
    hideTitles: boolean;
    spreadPossible: boolean;
    onchange: (p: Partial<ReaderPreferences>) => void;
    onreset: () => void;
  }
  let { prefs, hideTitles, spreadPossible, onchange, onreset }: Props = $props();

  type Row = { key: keyof ReaderPreferences; label: string; options: readonly (string | boolean | null)[] };
  const rows: Row[] = [
    { key: "mode", label: messages.settingsMode, options: ["paged", "scroll"] },
    { key: "theme", label: messages.settingsTheme, options: THEME_IDS },
    { key: "lineSpacing", label: messages.settingsLineSpacing, options: ["compact", "normal", "relaxed", "loose"] },
    { key: "paragraphSpacing", label: messages.settingsParagraphSpacing, options: ["none", "small", "large"] },
    { key: "indentStyle", label: messages.settingsIndent, options: ["indent", "block"] },
    { key: "align", label: messages.settingsAlign, options: ["start", "justify"] },
    { key: "hyphenate", label: messages.settingsHyphenate, options: [null, true, false] },
    { key: "margins", label: messages.settingsMargins, options: ["narrow", "normal", "wide"] },
    { key: "maxLineLength", label: messages.settingsWidth, options: ["narrow", "normal", "wide", "full"] },
    { key: "letterSpacing", label: messages.settingsLetterSpacing, options: ["normal", "wide", "wider"] },
    { key: "wordSpacing", label: messages.settingsWordSpacing, options: ["normal", "wide", "wider"] },
    { key: "warmth", label: messages.settingsWarmth, options: ["off", "low", "medium", "high"] },
    { key: "spread", label: messages.settingsSpread, options: ["auto", "never", "always"] },
    { key: "images", label: messages.settingsImages, options: ["show", "hide"] },
    { key: "footnotes", label: messages.settingsFootnotes, options: ["popover", "jump"] },
    { key: "pageTurnAnimation", label: messages.settingsAnimation, options: ["none", "fade", "slide"] },
  ];

  const stepName = (v: string | boolean | null): string =>
    v === null
      ? messages.settingsStep["follow"]!
      : v === true
        ? messages.settingsStep["on"]!
        : v === false
          ? messages.settingsStep["off"]!
          : (messages.settingsStep[v] ?? v);
  const valueKey = (v: string | boolean | null): string => String(v);

  // Each font's name is shown in its own face (WEB-20): load one face per family into this page, on demand.
  onMount(() => {
    for (const id of FONT_IDS) {
      const f = FONT_FAMILIES[id];
      const face = f.faces[0];
      const url = face ? FONT_URLS[fontKey(f, face)] : undefined;
      if (!face || !url) continue;
      void fetch(url)
        .then((r) => r.arrayBuffer())
        .then((data) => {
          const ff = new FontFace(f.family, data, {
            style: face.style,
            weight: face.weight,
            ...(face.unicodeRange ? { unicodeRange: face.unicodeRange } : {}),
          });
          document.fonts.add(ff);
          return ff.load();
        })
        .catch(() => {});
    }
  });
</script>

<p class="note">{messages.settingsPreview}</p>

<fieldset>
  <legend>{messages.settingsPresets}</legend>
  <div class="presets">
    {#each Object.keys(PRESETS) as id (id)}
      <button type="button" onclick={() => onchange(presetPreferences(id as PresetId, prefs))}>
        {messages.settingsPreset[id]}
      </button>
    {/each}
  </div>
</fieldset>

<fieldset>
  <legend>{messages.settingsSize}</legend>
  <div class="size">
    <button type="button" disabled={prefs.fontSize <= 1} onclick={() => onchange({ fontSize: prefs.fontSize - 1 })}>
      <span aria-hidden="true">{messages.settingsSmallerIcon}</span><span class="sr">{messages.settingsSmaller}</span>
    </button>
    <output aria-live="polite">{messages.settingsSizeStep(prefs.fontSize, FONT_SIZE_STEPS)}</output>
    <button
      type="button"
      disabled={prefs.fontSize >= FONT_SIZE_STEPS}
      onclick={() => onchange({ fontSize: prefs.fontSize + 1 })}
    >
      <span aria-hidden="true">{messages.settingsLargerIcon}</span><span class="sr">{messages.settingsLarger}</span>
    </button>
  </div>
  <label class="check">
    <input type="checkbox" checked={prefs.bolder} onchange={(e) => onchange({ bolder: e.currentTarget.checked })} />
    {messages.settingsBolder}
  </label>
</fieldset>

<fieldset>
  <legend>{messages.settingsFont}</legend>
  <div class="fonts">
    {#each FONT_IDS as id (id)}
      <label class="font">
        <input
          type="radio"
          name="fontFamily"
          value={id}
          checked={prefs.fontFamily === id}
          onchange={() => onchange({ fontFamily: id })}
        />
        <!-- Font names are proper names; the system stacks are described in the reader's language. -->
        {#if messages.settingsFontNames[id]}
          <span style:font-family={fontStack(id)}>{messages.settingsFontNames[id]}</span>
        {:else}
          <span style:font-family={fontStack(id)} translate="no">{FONT_FAMILIES[id].label}</span>
        {/if}
      </label>
    {/each}
  </div>
</fieldset>

{#each rows as row (row.key)}
  {#if row.key !== "spread" || spreadPossible}
    <fieldset>
      <legend>{row.label}</legend>
      <div class="choices">
        {#each row.options as v (valueKey(v))}
          <label>
            <input
              type="radio"
              name={row.key}
              value={valueKey(v)}
              checked={prefs[row.key] === v}
              onchange={() => onchange({ [row.key]: v } as Partial<ReaderPreferences>)}
            />
            <span>{stepName(v)}</span>
          </label>
        {/each}
      </div>
    </fieldset>
  {/if}
{/each}

<fieldset>
  <legend>{messages.settingsHideTitles}</legend>
  <label class="check">
    <input
      type="checkbox"
      checked={hideTitles}
      onchange={(e) => onchange({ hideUnreachedTitles: e.currentTarget.checked })}
    />
    {messages.settingsHideTitles}
  </label>
  <p class="note">{messages.settingsHideTitlesHint}</p>
</fieldset>

<fieldset>
  <legend>{messages.settingsProgress}</legend>
  <label class="check">
    <input
      type="checkbox"
      checked={prefs.offerMarkRead}
      onchange={(e) => onchange({ offerMarkRead: e.currentTarget.checked })}
    />
    {messages.settingsOfferMarkRead}
  </label>
  <p class="note">{messages.settingsOfferMarkReadHint}</p>
  <label class="check">
    {messages.settingsRecap}
    <select
      value={String(prefs.recapAfterDays)}
      onchange={(e) => onchange({ recapAfterDays: Number(e.currentTarget.value) })}
    >
      {#each [...new Set([1, 3, 7, 14, prefs.recapAfterDays])].filter((d) => d > 0).sort((a, b) => a - b) as d (d)}
        <option value={String(d)}>{messages.settingsRecapDays(d)}</option>
      {/each}
      <option value="0">{messages.settingsRecapNever}</option>
    </select>
  </label>
</fieldset>

<div class="foot">
  <button type="button" onclick={onreset}>{messages.settingsReset}</button>
  <p class="note">{messages.settingsMemoryOnly}</p>
  <a href="/licences/fonts">{messages.settingsFontLicences}</a>
</div>

<style>
  fieldset {
    border: 0;
    padding: 0;
    margin: 0 0 1rem;
  }
  legend {
    font-weight: 600;
    margin-block-end: 0.35rem;
  }
  .note {
    color: var(--muted);
    font-size: 0.9rem;
    margin: 0 0 1rem;
  }
  .presets,
  .choices {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
  }
  .choices label,
  .font {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-block-size: 2.5rem;
    padding: 0.15rem 0.6rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    cursor: pointer;
  }
  .choices label:has(input:checked),
  .font:has(input:checked) {
    background: var(--accent-surface);
    border-color: var(--accent);
    font-weight: 600;
  }
  .fonts {
    display: grid;
    gap: 0.35rem;
  }
  .font span {
    font-size: 1.15rem;
  }
  .size {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin-block-end: 0.5rem;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-block-size: 2.5rem;
  }
  button {
    font: inherit;
    min-block-size: 2.5rem;
    min-inline-size: 2.75rem;
    padding-inline: 0.75rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: transparent;
    color: var(--text);
    cursor: pointer;
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .sr {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .foot {
    display: grid;
    gap: 0.5rem;
    justify-items: start;
  }
</style>
