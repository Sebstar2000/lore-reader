<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The library (WEB-12 to WEB-14). Search and filters are a GET form, so they work before scripts load.
     Books in progress lead in a "continue reading" row (M08); collections arrive with M23. -->
<script lang="ts">
  import { enhance } from "$app/forms";
  import Alert from "#lib/components/Alert.svelte";
  import BookCard from "#lib/components/BookCard.svelte";
  import { messages } from "#lib/messages.ts";
  import { problemMessage } from "#lib/problem.ts";

  let { data } = $props();
  const f = $derived(data.filters);
</script>

<svelte:head><title>{messages.libraryTitle}</title></svelte:head>

<div class="head">
  <h1>{messages.libraryTitle}</h1>
  <a class="add" href="/add">{messages.addBooks}</a>
</div>

{#each data.notices as n (n.id)}
  <div class="notice">
    <Alert tone="info">
      <!-- Known kinds read from the message table (WEB-54); others show the server's own words. -->
      <span>{messages.noticeText[n.kind] ?? n.message}</span>
      <form method="POST" action="?/dismiss" use:enhance>
        <input type="hidden" name="id" value={n.id} />
        <button type="submit" class="link">{messages.dismiss}</button>
      </form>
    </Alert>
  </div>
{/each}

{#if data.continueReading.length}
  <section class="continue" aria-labelledby="continue-reading">
    <h2 id="continue-reading">{messages.continueReading}</h2>
    <ul class="books grid">
      {#each data.continueReading as book (book.id)}
        <li><BookCard {book} layout="grid" /></li>
      {/each}
    </ul>
  </section>
{/if}

<form method="GET" class="filters" role="search">
  <div class="search">
    <label for="q">{messages.searchLabel}</label>
    <div class="row">
      <!-- defaultValue, not value: text typed before scripts load survives hydration. The key gives a fresh
           field when the filter changes by navigation (such as "Clear filters"). -->
      {#key f["q"]}<input id="q" name="q" type="search" defaultValue={f["q"] ?? ""} />{/key}
      <button type="submit">{messages.search}</button>
    </div>
  </div>
  <div class="selects">
    <label>
      {messages.sortLabel}
      <select name="sort">
        <option value="added" selected={!f["sort"] || f["sort"] === "added"}>{messages.sortAdded}</option>
        <option value="title" selected={f["sort"] === "title"}>{messages.sortTitle}</option>
        <option value="author" selected={f["sort"] === "author"}>{messages.sortAuthor}</option>
        <option value="series" selected={f["sort"] === "series"}>{messages.sortSeries}</option>
        <option value="read" selected={f["sort"] === "read"}>{messages.sortRead}</option>
      </select>
    </label>
    <label>
      {messages.filterVisibility}
      <select name="visibility">
        <option value="">{messages.filterAny}</option>
        <option value="library" selected={f["visibility"] === "library"}>{messages.visibilityLibrary}</option>
        <option value="private" selected={f["visibility"] === "private"}>{messages.visibilityPrivate}</option>
        <option value="shared" selected={f["visibility"] === "shared"}>{messages.visibilityShared}</option>
      </select>
    </label>
    <label>
      {messages.filterReading}
      <select name="reading">
        <option value="">{messages.filterAny}</option>
        <option value="not-started" selected={f["reading"] === "not-started"}>{messages.readingNotStarted}</option>
        <option value="reading" selected={f["reading"] === "reading"}>{messages.readingInProgress}</option>
        <option value="finished" selected={f["reading"] === "finished"}>{messages.readingFinished}</option>
      </select>
    </label>
    <label>
      {messages.filterTier}
      <select name="tier">
        <option value="">{messages.filterAny}</option>
        <option value="readable" selected={f["tier"] === "readable"}>{messages.tierReadable}</option>
        <option value="searchable" selected={f["tier"] === "searchable"}>{messages.tierSearchable}</option>
      </select>
    </label>
    <label>
      {messages.filterProfile}
      <select name="profile">
        <option value="">{messages.filterAny}</option>
        {#each data.profiles as p (p.id)}
          <option value={p.id} selected={f["profile"] === p.id}>{p.label}</option>
        {/each}
        <option value="none" selected={f["profile"] === "none"}>{messages.profileNone}</option>
      </select>
    </label>
    <label>
      {messages.filterContributor}
      <select name="contributorId">
        <option value="">{messages.filterAny}</option>
        {#each data.contributors as c (c.id)}
          <option value={c.id} selected={f["contributorId"] === c.id}>{c.sortName}</option>
        {/each}
      </select>
    </label>
    <label>
      {messages.filterLanguage}
      {#key f["language"]}<input name="language" defaultValue={f["language"] ?? ""} size="6" />{/key}
    </label>
    <button type="submit">{messages.applyFilters}</button>
    {#if data.filtered}<a href="/">{messages.clearFilters}</a>{/if}
  </div>
</form>

<form method="POST" action="?/view" use:enhance class="view" aria-label={messages.viewLabel}>
  <span>{messages.viewLabel}:</span>
  <button name="view" value="grid" aria-pressed={data.view === "grid"}>{messages.viewGrid}</button>
  <button name="view" value="list" aria-pressed={data.view === "list"}>{messages.viewList}</button>
</form>

{#if data.error}
  <Alert>{problemMessage(data.error)}</Alert>
{:else if data.books.length === 0}
  {#if data.filtered}
    <p>{messages.libraryNoMatch}</p>
  {:else}
    <p>{messages.libraryEmpty} <a href="/add">{messages.libraryEmptyAdd}</a>.</p>
  {/if}
{:else}
  <ul class="books {data.view}">
    {#each data.books as book (book.id)}
      <li><BookCard {book} layout={data.view} /></li>
    {/each}
  </ul>
  {#if data.more}<p><a href={data.more}>{messages.moreBooks}</a></p>{/if}
{/if}

<style>
  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
    flex-wrap: wrap;
  }
  .add {
    font-weight: 600;
    min-block-size: 2.75rem;
    display: inline-flex;
    align-items: center;
  }
  .notice {
    margin-block-end: 0.75rem;
  }
  .continue {
    margin-block-end: 1.5rem;
  }
  .continue h2 {
    font-size: 1.1rem;
  }
  .notice form {
    display: inline;
    margin-inline-start: 0.5rem;
  }
  .filters {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    margin-block-end: 1rem;
  }
  .search label {
    font-weight: 600;
  }
  .row {
    display: flex;
    gap: 0.5rem;
  }
  .row input {
    flex: 1;
    min-inline-size: 0;
  }
  .selects {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
    align-items: end;
  }
  .selects label {
    display: flex;
    flex-direction: column;
    font-size: 0.9rem;
  }
  input,
  select,
  button {
    font: inherit;
    min-block-size: 2.75rem;
    padding-inline: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--surface);
    color: var(--text);
  }
  button {
    cursor: pointer;
  }
  button.link {
    border: none;
    background: none;
    color: var(--accent);
    text-decoration: underline;
    min-block-size: 1.5rem;
  }
  .view {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-block-end: 1rem;
  }
  .view button[aria-pressed="true"] {
    font-weight: 700;
    border-width: 2px;
  }
  .books {
    list-style: none;
    padding: 0;
    margin: 0;
    display: grid;
    gap: 0.75rem;
  }
  .books.grid {
    grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
  }
</style>
