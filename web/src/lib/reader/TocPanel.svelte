<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The table of contents (WEB-21): the book's own structure only, apparatus marked, the current section
     shown, and unreached titles by number when the reader asks for that. A long run of units (the numbered
     entries of one book) folds behind its count, and a reader can ask about any one unit (§4.1). -->
<script lang="ts" module>
  export interface TocEntry {
    id: string;
    label: string;
    level: number;
    apparatus: string;
    current: boolean;
    /** The unit this section is the whole of (an essay), to ask about. */
    unitId?: string;
    /** Shorter units inside the section, by their own label; `name` is how each is called on its own. */
    units: { id: string; label: string; name: string; sectionId: string; startSeq: number }[];
  }

  /** More units than this in one section are folded away until opened. */
  export const foldUnitsOver = 20;
</script>

<script lang="ts">
  import { messages } from "#lib/messages.ts";

  interface Props {
    entries: TocEntry[];
    onsection: (id: string) => void;
    onunit: (unit: { sectionId: string; startSeq: number }) => void;
    /** Ask the book about one unit; left out where nobody can be asked. */
    onask?: (unit: { id: string; name: string }) => void;
    /** Open "Where was I?" (WEB-58). */
    onrecap: () => void;
    /** The book's language and direction, for its own titles (WEB-54). */
    textLang?: { lang?: string; dir?: "ltr" | "rtl" };
  }
  let { entries, onsection, onunit, onask, onrecap, textLang = {} }: Props = $props();
</script>

{#snippet ask(id: string, name: string)}
  {#if onask}
    <button type="button" class="ask" aria-label={messages.readerAskUnit(name)} onclick={() => onask({ id, name })}>
      {messages.readerAsk}
    </button>
  {/if}
{/snippet}

{#snippet unitList(e: TocEntry)}
  <ol aria-label={messages.readerUnits}>
    {#each e.units as u (u.id)}
      <li class="row">
        <button type="button" class="unit" onclick={() => onunit(u)}>
          <span {...textLang}>{u.label}</span>
        </button>
        {@render ask(u.id, u.name)}
      </li>
    {/each}
  </ol>
{/snippet}

<button type="button" class="recap" onclick={onrecap}>{messages.recapTitle}</button>
<nav aria-label={messages.readerContents}>
  <ol>
    {#each entries as e (e.id)}
      <li class="level-{Math.min(3, Math.max(1, e.level))}">
        <div class="row">
          <button type="button" aria-current={e.current ? "location" : undefined} onclick={() => onsection(e.id)}>
            <span {...textLang}>{e.label}</span>
            {#if e.apparatus}<span class="tag">{e.apparatus}</span>{/if}
            {#if e.current}<span class="sr">{messages.readerCurrentSection}</span>{/if}
          </button>
          {#if e.unitId}{@render ask(e.unitId, e.label)}{/if}
        </div>
        {#if e.units.length > foldUnitsOver}
          <details open={e.current}>
            <summary>{messages.readerUnitCount(e.units.length)}</summary>
            {@render unitList(e)}
          </details>
        {:else if e.units.length}
          {@render unitList(e)}
        {/if}
      </li>
    {/each}
  </ol>
</nav>

<style>
  .recap {
    margin-block-end: 0.75rem;
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li ol {
    padding-inline-start: 1rem;
  }
  .level-2 {
    padding-inline-start: 1rem;
  }
  .level-3 {
    padding-inline-start: 2rem;
  }
  button {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    inline-size: 100%;
    min-block-size: 2.75rem;
    padding: 0.25rem 0.5rem;
    font: inherit;
    text-align: start;
    background: transparent;
    color: var(--text);
    border: 0;
    border-radius: 0.375rem;
    cursor: pointer;
  }
  button:hover {
    background: var(--accent-surface);
  }
  button[aria-current] {
    font-weight: 700;
    background: var(--accent-surface);
  }
  .row {
    display: flex;
    align-items: center;
  }
  .row > button:first-child {
    flex: 1;
    min-inline-size: 0;
  }
  .ask {
    inline-size: auto;
    flex: none;
    color: var(--muted);
    font-size: 0.85rem;
  }
  summary {
    min-block-size: 2.25rem;
    padding: 0.4rem 0.5rem;
    margin-inline-start: 1rem;
    color: var(--muted);
    cursor: pointer;
  }
  .unit {
    min-block-size: 2.25rem;
    color: var(--muted);
  }
  .tag {
    font-size: 0.8rem;
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: 1rem;
    padding: 0 0.5rem;
    white-space: nowrap;
  }
  .sr {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
</style>
