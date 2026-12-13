<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Renders the sanitised Markdown subset (WEB-6). Text is always set as text, never as HTML (WEB-I5). -->
<script lang="ts">
  import { parseMarkdown, type Block, type Inline } from "#lib/markdown.ts";

  let { source }: { source: string } = $props();
  const blocks = $derived(parseMarkdown(source));
</script>

{#snippet inline(nodes: Inline[])}
  {#each nodes as n, i (i)}
    {#if n.kind === "text"}{n.text}{:else if n.kind === "em"}<em>{@render inline(n.children)}</em>{:else}<strong>
        {@render inline(n.children)}
      </strong>{/if}
  {/each}
{/snippet}

{#snippet block(list: Block[])}
  {#each list as b, i (i)}
    {#if b.kind === "paragraph"}
      <p>{@render inline(b.children)}</p>
    {:else if b.kind === "list"}
      <svelte:element this={b.ordered ? "ol" : "ul"}>
        {#each b.items as item, j (j)}<li>{@render inline(item)}</li>{/each}
      </svelte:element>
    {:else}
      <blockquote>{@render block(b.children)}</blockquote>
    {/if}
  {/each}
{/snippet}

<div class="markdown">{@render block(blocks)}</div>
