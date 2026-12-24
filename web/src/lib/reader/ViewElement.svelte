<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- One statement about the book with a button for each place that says it (EXP-4, EXP-16). -->
<script lang="ts">
  import { messages } from "#lib/messages.ts";
  import type { Range, ViewElement } from "./views.ts";

  interface Props {
    element: ViewElement;
    textLang: Record<string, string>;
    ongo: (range: Range) => void;
  }
  let { element, textLang, ongo }: Props = $props();
</script>

<p>
  {#if element.later}<span class="later">{messages.convAhead}</span>{/if}
  <span {...textLang}>{element.text}</span>
  {#each element.citations as c, i (i)}
    <button type="button" class="cite" onclick={() => ongo(c)}>
      {messages.viewPassage(element.citations.length > 1 ? i + 1 : null)}
    </button>
  {/each}
</p>

<style>
  p {
    margin: 0 0 0.75rem;
  }
  .cite {
    font-size: 0.8rem;
    margin-inline-start: 0.25rem;
  }
  .later {
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--muted);
  }
</style>
