<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A reader panel (WEB-51, WEB-52): a modal bottom sheet on compact windows, a modal side panel on medium
     ones, and on expanded windows a non-modal panel docked beside the text, which reflows to make room. In
     every form focus moves in when it opens, Escape closes it, and focus returns to what opened it. -->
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
    /** Docked beside the text (expanded windows): not modal, so the text stays usable. */
    docked?: boolean;
    /** The content ends in its own bar stuck to the bottom edge, so the body leaves no space below it. */
    flush?: boolean;
    /** Where focus goes on close when what opened the panel is gone (a toolbar that closed as it was pressed). */
    fallback?: () => HTMLElement | null;
  }
  let { open, title, id, onclose, children, clear = false, docked = false, flush = false, fallback }: Props = $props();
  let dialog: HTMLDialogElement | undefined = $state();
  /** What had focus when the panel opened, to return to on close (WEB-52). */
  let returnTo: HTMLElement | null = null;
  /** Set while the panel closes only to reopen in another form (the window changed class). */
  let switching = false;
  /** Whether the host has been told the panel opened and not yet that it closed. */
  let shown = false;

  $effect(() => {
    const d = dialog;
    if (!d) return;
    const modal = !docked;
    if (open && d.open && d.matches(":modal") !== modal) {
      switching = true;
      d.close();
      switching = false;
    }
    if (open && !d.open) {
      shown = true;
      if (!returnTo) returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (modal) d.showModal();
      else {
        d.show();
        // A docked panel is not modal, so the browser need not move focus: move it to the panel's heading.
        d.querySelector<HTMLElement>(".close")?.focus();
      }
    }
    if (!open && d.open) d.close();
  });

  /**
   * Tells the host the panel closed, once. Called as soon as the reader closes it (Escape or the Close
   * button), not only from the `close` event, which the browser fires a task later: until the host knows,
   * it treats the panel as open and ignores the reader's shortcuts.
   */
  function closed(): void {
    if (switching || !shown) return;
    shown = false;
    const to = returnTo;
    returnTo = null;
    const now = document.activeElement;
    if (to?.isConnected && to !== document.body) to.focus();
    // Not when another panel has opened in its place and taken focus.
    else if (!now || now === document.body || dialog?.contains(now)) fallback?.()?.focus();
    onclose();
  }

  function keydown(e: KeyboardEvent): void {
    // A modal dialog closes on Escape by itself; a docked one is told to.
    if (e.key === "Escape" && docked) {
      e.preventDefault();
      dialog?.close();
      closed();
    }
  }
</script>

<dialog
  bind:this={dialog}
  class:clear
  class:docked
  aria-labelledby="{id}-title"
  onclose={closed}
  oncancel={(e) => {
    // Closed here and now, not when this event has ended: until it is, nothing outside a modal can take focus.
    e.preventDefault();
    dialog?.close();
    closed();
  }}
  onkeydown={keydown}
>
  <div class="head">
    <h2 id="{id}-title">{title}</h2>
    <button
      type="button"
      class="close"
      onclick={() => {
        dialog?.close();
        closed();
      }}
    >
      {messages.readerClose}
    </button>
  </div>
  <div class="body" class:flush>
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
    dialog,
    dialog.docked {
      inset-block: 0;
      inset-inline: auto 0;
      inline-size: 24rem;
      max-block-size: 100dvh;
      block-size: 100dvh;
      border-radius: 0;
      border-block: 0;
      border-inline-end: 0;
    }
    dialog.docked {
      inline-size: var(--dock-width, 24rem);
      z-index: 3;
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
  /* A sticky bar stops at the body's padding, and what scrolls past would show in the space below it. */
  .body.flush {
    padding-block-end: 0;
  }
</style>
