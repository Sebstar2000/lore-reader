<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- "Where was I?" (WEB-58): the book so far up to the reader's place, and their own latest highlights and
     notes. Built from what is stored; opening it calls no model. -->
<script lang="ts">
  import { messages } from "#lib/messages.ts";
  import { problemMessage } from "#lib/problem.ts";
  import { type Answer, emptyRecap, type Range, type Recap } from "./views.ts";
  import ViewElement from "./ViewElement.svelte";

  interface Props {
    answer: Answer<Recap> | null;
    textLang: Record<string, string>;
    ongo: (range: Range) => void;
  }
  let { answer, textLang, ongo }: Props = $props();
</script>

<div class="recap" aria-live="polite">
  {#if !answer}
    <p class="muted">{messages.viewLoading}</p>
  {:else if !answer.ok}
    <p role="alert">{problemMessage(answer.problem)}</p>
  {:else if emptyRecap(answer.data)}
    <p>{messages.recapEmpty}</p>
  {:else}
    <p class="muted">{answer.data.label}</p>
    {#if answer.data.summary}<ViewElement element={answer.data.summary} {textLang} {ongo} />{/if}
    {#if answer.data.since.length}
      <h3>{answer.data.summary ? messages.recapSince : messages.recapLately}</h3>
      {#each answer.data.since as e, i (i)}<ViewElement element={e} {textLang} {ongo} />{/each}
    {/if}
    {#if answer.data.notes.length}
      <h3>{messages.recapNotes}</h3>
      <ul>
        {#each answer.data.notes as n (n.id)}
          <li>
            <blockquote {...textLang}>{n.quote}</blockquote>
            {#if n.note}<p>{n.note}</p>{/if}
            <button type="button" onclick={() => ongo(n.range)}>{messages.viewPassage(null)}</button>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</div>

<style>
  h3 {
    margin: 0.75rem 0 0.35rem;
    font-size: 1rem;
  }
  .muted {
    color: var(--muted);
    font-size: 0.9rem;
    margin: 0 0 0.5rem;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.75rem;
  }
  li p {
    margin: 0.25rem 0;
  }
  li button {
    font-size: 0.8rem;
  }
  blockquote {
    margin: 0 0 0.25rem;
    padding-inline-start: 0.6rem;
    border-inline-start: 3px solid var(--border);
    font-style: italic;
  }
</style>
