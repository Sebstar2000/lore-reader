<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A reader panel (WEB-51, WEB-52): a modal dialog that is a bottom sheet on phones and a side panel on wider
     windows. The native dialog moves focus in, closes on Escape and returns focus to what opened it. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { messages } from "#lib/messages.ts";

  interface Props {
    open: boolean;
    title: string;
    id: string;
    onclose: () => void;
    children: Snippet;
    /** Keep the backdrop clear so the text behind stays visible (the settings' live preview). */
    clear?: boolean;
  }
  let { open, title, id, onclose, children, clear = false }: Props = $props();
  let dialog: HTMLDialogElement | undefined = $state();

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  });
</script>

<dialog bind:this={dialog} class:clear aria-labelledby="{id}-title" {onclose}>
  <div class="head">
    <h2 id="{id}-title">{title}</h2>
    <button type="button" class="close" onclick={() => dialog?.close()}>{messages.readerClose}</button>
  </div>
  <div class="body">
    {#if open}{@render children()}{/if}
  </div>
</dialog>

<style>
  dialog {
    position: fixed;
    margin: 0;
    padding: 0;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    inset-block: auto 0;
    inset-inline: 0;
    inline-size: 100%;
    max-inline-size: 100%;
    max-block-size: 70dvh;
    border-radius: 0.75rem 0.75rem 0 0;
    padding-block-end: env(safe-area-inset-bottom);
    display: none;
    flex-direction: column;
  }
  dialog[open] {
    display: flex;
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 0.3);
  }
  dialog.clear::backdrop {
    background: transparent;
  }
  @media (min-width: 48rem) {
    dialog {
      inset-block: 0;
      inset-inline: auto 0;
      inline-size: 24rem;
      max-block-size: 100dvh;
      block-size: 100dvh;
      border-radius: 0;
      border-block: 0;
      border-inline-end: 0;
    }
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.5rem 1rem;
    border-block-end: 1px solid var(--border);
  }
  h2 {
    margin: 0;
    font-size: 1.1rem;
  }
  .close {
    font: inherit;
    min-block-size: 2.75rem;
    padding-inline: 1rem;
    background: transparent;
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    cursor: pointer;
  }
  .body {
    overflow-y: auto;
    padding: 0.75rem 1rem 1.5rem;
    overscroll-behavior: contain;
  }
</style>
