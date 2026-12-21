<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Book knowledge (part of WEB-47): each book's knowledge facets and their state, and planning a run. -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import { bookLang } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";

  let { data, form: result } = $props();
  const form = $derived(result as { message?: string; notice?: string; book?: string } | null);
  const facetName = (f: string): string => messages.knowledgeFacet[f] ?? f;
</script>

<svelte:head><title>{messages.adminKnowledge}</title></svelte:head>

<div class="narrow">
  <h1>{messages.adminKnowledge}</h1>
  <p>{messages.knowledgeIntro}</p>
  <p>
    <a href="/admin/knowledge">{messages.knowledgeRefresh}</a> · <a href="/admin/jobs">{messages.adminJobs}</a>
  </p>

  {#if form?.message}<Alert>{form.message}</Alert>{/if}
  {#if form?.notice}<Alert tone="info">{form.notice} <a href="/admin/jobs">{messages.knowledgeSeeJob}</a></Alert>{/if}

  {#if !data.books.some((b) => b.facets.length > 0)}
    <p>{messages.knowledgeNone}</p>
  {/if}
  {#if data.truncated}<p>{messages.knowledgeTruncated}</p>{/if}

  {#each data.books as b (b.id)}
    <section class="card" aria-labelledby="book-{b.id}">
      <h2 id="book-{b.id}"><span translate="no" {...bookLang(b.language)}>{b.title}</span></h2>
      <p>{messages.knowledgeProfile(b.profile)} · {messages.knowledgeTier[b.tier] ?? b.tier}</p>
      {#if b.facets.length === 0}
        <p>{messages.knowledgeNoFacets} <a href="/books/{b.id}">{messages.knowledgeChooseProfile}</a></p>
      {/if}
      {#each b.facets as f (f.facet)}
        {@const s = f.status}
        <div class="facet">
          <h3>{facetName(f.facet)}</h3>
          <p>{messages.knowledgeState[s?.state ?? "pending"] ?? s?.state}</p>
          {#if s?.state === "stale"}<p>{messages.knowledgeStale}</p>{/if}
          {#if s?.reason && s.state !== "ready"}
            <p>{messages.knowledgeReason[s.reason] ?? s.reason}</p>
          {/if}
          {#if s?.jobId}<p><a href="/admin/jobs#job-{s.jobId}">{messages.knowledgeSeeJob}</a></p>{/if}
          {#if s?.state !== "running"}
            <form method="POST" action="?/plan">
              <input type="hidden" name="book" value={b.id} />
              <input type="hidden" name="facet" value={f.facet} />
              <Button variant={s?.state === "ready" ? "quiet" : "primary"}>
                {s?.state === "ready" ? messages.knowledgePlanAgain : messages.knowledgePlan}<span
                  class="visually-hidden"
                >
                  ({b.title}, {facetName(f.facet)})
                </span>
              </Button>
            </form>
          {/if}
        </div>
      {/each}
    </section>
  {/each}
</div>

<style>
  h2 {
    font-size: 1.2rem;
    margin-block: 0 0.25rem;
  }
  h3 {
    font-size: 1rem;
    margin-block: 0.75rem 0.25rem;
  }
  .card {
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    padding: 1rem;
    margin-block-end: 1rem;
  }
  .card p {
    margin-block: 0 0.5rem;
  }
  .facet {
    border-block-start: 1px solid var(--border);
    padding-block-start: 0.5rem;
    margin-block-start: 0.5rem;
  }
</style>
