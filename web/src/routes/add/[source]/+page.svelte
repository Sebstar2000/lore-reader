<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Search an enabled public-domain source and add a book from it (WEB-17). Every result carries the
     source's rights note; adding opens the same preflight review as an upload. -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import { messages } from "#lib/messages.ts";

  let { data, form } = $props();
  const s = $derived(data.source);
</script>

<svelte:head><title>{messages.addFromSource(s.displayName)}</title></svelte:head>

<div class="narrow">
  <h1>{messages.addFromSource(s.displayName)}</h1>
  <p>{messages.addFromSourceIntro(s.displayName)} {s.rightsNote}</p>

  {#if form?.message}<Alert>{form.message}</Alert>{/if}

  <form method="GET" role="search" class="search">
    <label for="q">{messages.sourceSearchLabel}</label>
    <div class="row">
      <input id="q" name="q" type="search" value={data.q} maxlength="200" />
      <Button>{messages.search}</Button>
    </div>
  </form>

  {#if data.unavailable}
    <Alert>{data.unavailable}</Alert>
  {:else if data.results}
    <p aria-live="polite">{messages.sourceResults(data.results.total)}</p>
    {#if data.results.items.length === 0}
      <p>{messages.sourceNoMatch}</p>
    {:else}
      <ul class="results">
        {#each data.results.items as e (e.id)}
          <li>
            <p class="title">{e.title}</p>
            {#if e.authors}<p>{e.authors}</p>{/if}
            <p class="meta">
              {messages.sourceNumber(e.id)}{#if e.language}
                · {e.language}{/if} · {messages.publicDomainFrom(s.displayName)}
            </p>
            {#if e.bookId}
              <a href="/books/{e.bookId}">{messages.sourceAlready}<span class="visually-hidden"> ({e.title})</span></a>
            {:else}
              <div class="actions">
                <form method="POST">
                  <input type="hidden" name="sourceBookId" value={e.id} />
                  <input type="hidden" name="visibility" value="library" />
                  <Button>{messages.sourceAddLibrary}<span class="visually-hidden"> ({e.title})</span></Button>
                </form>
                <form method="POST">
                  <input type="hidden" name="sourceBookId" value={e.id} />
                  <input type="hidden" name="visibility" value="private" />
                  <Button variant="quiet">
                    {messages.sourceAddPrivate}<span class="visually-hidden"> ({e.title})</span>
                  </Button>
                </form>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
      {#if data.results.nextCursor}
        <a href="?q={encodeURIComponent(data.q)}&cursor={data.results.nextCursor}">{messages.sourceMore}</a>
      {/if}
    {/if}
  {/if}
</div>

<style>
  .search label {
    font-weight: 600;
  }
  .row {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }
  input[type="search"] {
    flex: 1 1 12rem;
    font: inherit;
    min-block-size: 2.75rem;
    padding-inline: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--surface);
    color: var(--text);
  }
  .results {
    list-style: none;
    padding: 0;
  }
  .results li {
    border-block-end: 1px solid var(--border);
    padding-block: 0.75rem;
  }
  .results p {
    margin: 0.125rem 0;
  }
  .title {
    font-weight: 600;
  }
  .meta {
    font-size: 0.9rem;
  }
  .actions {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
    margin-block-start: 0.5rem;
  }
  .actions form {
    margin: 0;
  }
  a {
    min-block-size: 2.75rem;
    display: inline-flex;
    align-items: center;
  }
</style>
