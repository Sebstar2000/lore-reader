<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- "Who is this?" (EXP-16 to EXP-18): a short card for each person or thing the selected words name, from
     what the reader has read. A name not learned yet and a name the book never uses look the same here. -->
<script lang="ts">
  import { messages } from "#lib/messages.ts";
  import { problemMessage } from "#lib/problem.ts";
  import type { Answer, Range, Who, WhoCard } from "./views.ts";
  import ViewElement from "./ViewElement.svelte";

  interface Props {
    /** The selected words. */
    text: string;
    /** Null while the answer is on its way. */
    answer: Answer<Who> | null;
    textLang: Record<string, string>;
    ongo: (range: Range) => void;
    /** Ask the book more about them. */
    onask: (card: WhoCard) => void;
    /** Talk with them, where they can be. */
    ontalk: (card: WhoCard) => void;
  }
  let { text, answer, textLang, ongo, onask, ontalk }: Props = $props();
</script>

<div class="who" aria-live="polite">
  {#if !answer}
    <p class="muted">{messages.viewLoading}</p>
  {:else if !answer.ok}
    <p role="alert">{problemMessage(answer.problem)}</p>
  {:else if answer.data.matches.length === 0}
    <p>{messages.whoNone(text.trim())}</p>
    <p class="muted">{messages.whoNoneHint}</p>
  {:else}
    <p class="muted">{answer.data.label}</p>
    {#if answer.data.matches.length > 1}<p>{messages.whoSeveral(answer.data.matches.length)}</p>{/if}
    {#each answer.data.matches as m (m.entityId)}
      <section aria-labelledby="who-{m.entityId}">
        <h3 id="who-{m.entityId}" {...textLang}>{m.name}</h3>
        {#if m.aliases.length}
          <p class="muted">{messages.whoAlso} <span {...textLang}>{m.aliases.join(", ")}</span></p>
        {/if}
        {#if m.summary}<ViewElement element={m.summary} {textLang} {ongo} />{/if}
        {#if m.facts.length}
          <h4>{messages.whoLately}</h4>
          {#each m.facts as f, i (i)}<ViewElement element={f} {textLang} {ongo} />{/each}
        {/if}
        {#if !m.summary && m.facts.length === 0}<p class="muted">{messages.whoLittle}</p>{/if}
        <div class="actions">
          <button type="button" onclick={() => onask(m)}>{messages.whoAsk}</button>
          {#if m.voiceId}<button type="button" onclick={() => ontalk(m)}>{messages.whoTalk(m.name)}</button>{/if}
        </div>
      </section>
    {/each}
  {/if}
</div>

<style>
  section {
    border-block-start: 1px solid var(--border);
    padding-block: 0.75rem;
  }
  h3,
  h4 {
    margin: 0 0 0.35rem;
  }
  h4 {
    font-size: 0.9rem;
  }
  .muted {
    color: var(--muted);
    font-size: 0.9rem;
    margin: 0 0 0.5rem;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
</style>
