<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The app shell: skip link, header with navigation, main landmark, and the source code link on every
     page (WEB-4, WEB-52). Mobile first: one column, the navigation wraps on narrow screens (WEB-51). -->
<script lang="ts">
  import "../app.css";
  import { messages } from "#lib/messages.ts";
  import { page } from "$app/state";

  let { data, children } = $props();
  // The reader is full screen: its own chrome carries navigation and the source code link (WEB-4, WEB-19).
  const immersive = $derived(page.route.id?.startsWith("/read/") ?? false);
</script>

<svelte:head>
  <title>{data.meta.displayName}</title>
</svelte:head>

{#if immersive}
  {@render children()}
{:else}
  <a class="skip" href="#main">{messages.skipToContent}</a>

  <header>
    <div class="bar">
      <a class="brand" href="/" translate="no">{data.meta.displayName}</a>
      {#if data.user}
        <nav aria-label={messages.primaryNav}>
          <a href="/" aria-current={page.url.pathname === "/" ? "page" : undefined}>{messages.library}</a>
          <a href="/add" aria-current={page.url.pathname === "/add" ? "page" : undefined}>{messages.addBooks}</a>
          {#if data.user.role === "admin"}
            <a href="/admin" aria-current={page.url.pathname.startsWith("/admin") ? "page" : undefined}>
              {messages.admin}
            </a>
          {/if}
        </nav>
        <form method="POST" action="/sign-out" class="account">
          <a class="who" href="/account" aria-current={page.url.pathname === "/account" ? "page" : undefined}>
            {messages.signedInAs(data.user.displayName)}
          </a>
          <button type="submit">{messages.signOut}</button>
        </form>
      {/if}
    </div>
  </header>

  <main id="main" tabindex="-1">
    {@render children()}
  </main>

  <footer>
    <a href={data.meta.sourceCodeUrl} rel="noreferrer">{messages.sourceCode}</a>
    {#if data.meta.serverVersion}<span>{data.meta.serverVersion}</span>{/if}
  </footer>
{/if}

<style>
  .skip {
    position: absolute;
    inset-inline-start: 0.5rem;
    inset-block-start: -4rem;
    padding: 0.5rem 1rem;
    background: var(--surface);
    color: var(--text);
    z-index: 10;
  }
  .skip:focus {
    inset-block-start: 0.5rem;
  }
  header {
    border-block-end: 1px solid var(--border);
    background: var(--surface);
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 1.5rem;
    max-inline-size: 60rem;
    margin-inline: auto;
    padding: 0.5rem 1rem;
  }
  .brand {
    font-weight: 700;
    font-size: 1.25rem;
    color: var(--text);
    text-decoration: none;
    min-block-size: 2.75rem;
    display: inline-flex;
    align-items: center;
  }
  nav {
    display: flex;
    flex-wrap: wrap;
    gap: 0 1rem;
  }
  nav a {
    min-block-size: 2.75rem;
    display: inline-flex;
    align-items: center;
  }
  nav a[aria-current="page"] {
    font-weight: 700;
  }
  .account {
    margin-inline-start: auto;
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }
  .who {
    min-block-size: 2.75rem;
    display: inline-flex;
    align-items: center;
    color: var(--muted);
  }
  .account button {
    font: inherit;
    min-block-size: 2.75rem;
    padding-inline: 0.75rem;
    background: transparent;
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    cursor: pointer;
  }
  main {
    max-inline-size: 60rem;
    margin-inline: auto;
    padding: 1.5rem 1rem 3rem;
  }
  main:focus {
    outline: none;
  }
  footer {
    display: flex;
    gap: 1rem;
    justify-content: center;
    padding: 1rem;
    color: var(--muted);
    font-size: 0.9rem;
  }
  footer a {
    min-block-size: 1.5rem;
    display: inline-flex;
    align-items: center;
  }
</style>
