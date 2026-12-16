<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Search in book (WEB-22, ENG-37, ENG-38). Under a progressive or per-unit policy, matches past the reader's
     point are hidden behind one line, with no count and no snippet, until the reader asks to see them. -->
<script lang="ts" module>
  import type { SearchHit } from "@lore/engine";

  export interface SearchState {
    query: string;
    wholeWord: boolean;
    caseSensitive: boolean;
    includeLater: boolean;
    running: boolean;
    hits: SearchHit[];
    laterHidden: boolean;
    truncated: boolean;
    done: boolean;
  }

  export const emptySearch = (): SearchState => ({
    query: "",
    wholeWord: false,
    caseSensitive: false,
    includeLater: false,
    running: false,
    hits: [],
    laterHidden: false,
    truncated: false,
    done: false,
  });
</script>

<script lang="ts">
  import { messages } from "#lib/messages.ts";

  interface Props {
    search: SearchState;
    label: (sectionId: string) => string;
    onsearch: (s: { query: string; wholeWord: boolean; caseSensitive: boolean; includeLater: boolean }) => void;
    onpick: (hit: SearchHit) => void;
    /** The book's language and direction, for its titles and snippets (WEB-54). */
    textLang?: { lang?: string; dir?: "ltr" | "rtl" };
  }
  let { search, label, onsearch, onpick, textLang = {} }: Props = $props();
  // The form keeps its own copy of what the reader types; results come from the host.
  let query = $state("");
  let wholeWord = $state(false);
  let caseSensitive = $state(false);
  $effect.pre(() => {
    query = search.query;
    wholeWord = search.wholeWord;
    caseSensitive = search.caseSensitive;
  });

  function submit(e: SubmitEvent): void {
    e.preventDefault();
    onsearch({ query, wholeWord, caseSensitive, includeLater: false });
  }
</script>

<form role="search" onsubmit={submit}>
  <label>
    <span>{messages.readerSearchLabel}</span>
    <input type="search" bind:value={query} maxlength="200" autocomplete="off" />
  </label>
  <div class="options">
    <label><input type="checkbox" bind:checked={wholeWord} /> {messages.readerSearchWholeWord}</label>
    <label><input type="checkbox" bind:checked={caseSensitive} /> {messages.readerSearchMatchCase}</label>
  </div>
  <button type="submit">{messages.readerSearchButton}</button>
</form>

<div aria-live="polite" class="status">
  {#if search.running}
    {messages.readerSearchRunning}
  {:else if search.done}
    {search.hits.length ? messages.readerSearchCount(search.hits.length, search.truncated) : messages.readerSearchNone}
  {/if}
</div>

{#if search.hits.length}
  <ol class="hits">
    {#each search.hits as h, i (i)}
      <li>
        <button type="button" onclick={() => onpick(h)}>
          <span class="where">
            <span {...textLang}>{label(h.sectionId)}</span> · {messages.readerLocationShort(h.location)}
            {#if h.later}<span class="tag">{messages.readerSearchLater}</span>{/if}
          </span>
          <span class="snippet" {...textLang}>{h.snippet.before}<mark>{h.snippet.match}</mark>{h.snippet.after}</span>
        </button>
      </li>
    {/each}
  </ol>
{/if}

{#if search.done && search.laterHidden}
  <p class="later">
    {messages.readerSearchLaterHidden}
    <button
      type="button"
      class="reveal"
      onclick={() =>
        onsearch({
          query: search.query,
          wholeWord: search.wholeWord,
          caseSensitive: search.caseSensitive,
          includeLater: true,
        })}
    >
      {messages.readerSearchShowLater}
    </button>
  </p>
{/if}

<style>
  form {
    display: grid;
    gap: 0.5rem;
  }
  label span {
    display: block;
    font-weight: 600;
  }
  input[type="search"] {
    font: inherit;
    inline-size: 100%;
    min-block-size: 2.75rem;
    padding: 0.25rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--page);
    color: var(--text);
  }
  .options {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1rem;
  }
  .options label {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-block-size: 2rem;
  }
  form > button,
  .reveal {
    font: inherit;
    min-block-size: 2.75rem;
    padding-inline: 1rem;
    border-radius: 0.375rem;
    border: 1px solid var(--border);
    background: var(--accent);
    color: var(--on-accent);
    cursor: pointer;
  }
  .reveal {
    background: transparent;
    color: var(--text);
    margin-block-start: 0.5rem;
  }
  .status {
    margin-block: 0.75rem;
    color: var(--muted);
  }
  .hits {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .hits button {
    display: grid;
    gap: 0.15rem;
    inline-size: 100%;
    padding: 0.5rem;
    font: inherit;
    text-align: start;
    background: transparent;
    color: var(--text);
    border: 0;
    border-block-end: 1px solid var(--border);
    cursor: pointer;
  }
  .hits button:hover {
    background: var(--accent-surface);
  }
  .where {
    font-size: 0.85rem;
    color: var(--muted);
  }
  .tag {
    margin-inline-start: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 1rem;
    padding: 0 0.4rem;
  }
  mark {
    background: #e9d5ff;
    color: #1c1b19;
  }
  .later {
    margin-block-start: 1rem;
    color: var(--muted);
  }
</style>
