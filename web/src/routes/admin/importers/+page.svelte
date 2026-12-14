<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Public-domain sources (SRV-45): enable each, download its catalogue, allow confident jobs to skip review. -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import { formatDate } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";

  let { data, form: result } = $props();
  const form = $derived(result as { message?: string; saved?: boolean; refreshing?: string } | null);
</script>

<svelte:head><title>{messages.adminImporters}</title></svelte:head>

<div class="narrow">
  <h1>{messages.adminImporters}</h1>
  <p>{messages.importersIntro}</p>

  {#if form?.message}<Alert>{form.message}</Alert>{/if}
  {#if form?.saved}<Alert tone="info">{messages.importerSaved}</Alert>{/if}
  {#if form?.refreshing}<Alert tone="info">{messages.importerRefreshStarted}</Alert>{/if}

  <form method="POST" action="?/save">
    {#each data.sources as s (s.id)}
      <label class="check">
        <input type="checkbox" name="enabled-{s.id}" defaultChecked={s.enabled} />
        {messages.importerEnabled(s.displayName)}
      </label>
    {/each}
    <label class="check">
      <input type="checkbox" name="autoConfirm" defaultChecked={data.autoConfirm} />
      {messages.importerAutoConfirm}
    </label>
    <Button>{messages.importerSave}</Button>
  </form>

  {#each data.sources as s (s.id)}
    <section aria-labelledby="source-{s.id}">
      <h2 id="source-{s.id}">{s.displayName}</h2>
      <p>
        {s.terms.summary}
        <a href={s.terms.url} rel="noreferrer">{messages.importerTerms}</a>
        ({messages.importerTermsChecked(s.terms.checked)}).
      </p>
      <p>{s.boilerplate}</p>
      {#if s.catalog.refreshing}
        <p>{messages.importerRefreshing}</p>
      {:else if s.catalog.refreshedAt}
        <p>{messages.importerCatalog(s.catalog.entries, formatDate(s.catalog.refreshedAt))}</p>
      {:else}
        <p>{messages.importerNoCatalog}</p>
      {/if}
      {#if s.catalog.lastError}<Alert>{messages.importerRefreshFailed(s.catalog.lastError)}</Alert>{/if}
      <form method="POST" action="?/refresh">
        <input type="hidden" name="id" value={s.id} />
        <Button variant="quiet" disabled={s.catalog.refreshing}>
          {messages.importerRefresh}<span class="visually-hidden"> ({s.displayName})</span>
        </Button>
      </form>
    </section>
  {/each}
</div>

<style>
  h2 {
    font-size: 1.1rem;
    margin-block: 1.5rem 0.5rem;
  }
  .check {
    display: flex;
    gap: 0.5rem;
    align-items: flex-start;
    margin-block-end: 0.75rem;
  }
  input[type="checkbox"] {
    inline-size: 1.25rem;
    block-size: 1.25rem;
    flex: none;
  }
</style>
