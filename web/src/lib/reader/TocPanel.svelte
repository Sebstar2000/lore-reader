<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The table of contents (WEB-21): the book's own structure only, apparatus marked, the current section
     shown, and unreached titles by number when the reader asks for that. -->
<script lang="ts" module>
  import type { Locator } from "@lore/engine";

  export interface TocEntry {
    id: string;
    label: string;
    level: number;
    apparatus: string;
    current: boolean;
    units: { id: string; label: string; locator: Locator }[];
  }
</script>

<script lang="ts">
  import { messages } from "#lib/messages.ts";

  interface Props {
    entries: TocEntry[];
    onsection: (id: string) => void;
    onunit: (locator: Locator) => void;
    /** Open "Where was I?" (WEB-58). */
    onrecap: () => void;
    /** The book's language and direction, for its own titles (WEB-54). */
    textLang?: { lang?: string; dir?: "ltr" | "rtl" };
  }
  let { entries, onsection, onunit, onrecap, textLang = {} }: Props = $props();
</script>

<button type="button" class="recap" onclick={onrecap}>{messages.recapTitle}</button>
<nav aria-label={messages.readerContents}>
  <ol>
    {#each entries as e (e.id)}
      <li class="level-{Math.min(3, Math.max(1, e.level))}">
        <button type="button" aria-current={e.current ? "location" : undefined} onclick={() => onsection(e.id)}>
          <span {...textLang}>{e.label}</span>
          {#if e.apparatus}<span class="tag">{e.apparatus}</span>{/if}
          {#if e.current}<span class="sr">{messages.readerCurrentSection}</span>{/if}
        </button>
        {#if e.units.length}
          <ol aria-label={messages.readerUnits}>
            {#each e.units as u (u.id)}
              <li>
                <button type="button" class="unit" onclick={() => onunit(u.locator)}>
                  <span {...textLang}>{u.label}</span>
                </button>
              </li>
            {/each}
          </ol>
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
