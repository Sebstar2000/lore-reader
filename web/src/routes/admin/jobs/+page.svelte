<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- AI jobs and approvals (WEB-47 in part): cost estimates to approve, running jobs, and recent results. -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import { bookLang, formatDate, formatMoney, formatMoneyRange } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";
  import type { IngestionJob } from "#lib/types.ts";

  let { data, form: result } = $props();
  const form = $derived(result as { message?: string; notice?: string; jobId?: string } | null);
  const searchShown = $derived(data.waiting.filter((j) => j.kind === "passages" && j.preview));

  const what = (j: IngestionJob): string =>
    j.kind === "passages"
      ? messages.jobKindEmbed
      : j.kind === "terms"
        ? messages.jobKindTerms
        : messages.jobKindFacet(j.facet || j.kind);
  const errorText = (code: string): string => messages.aiErrors[code] ?? messages.jobErrorOther(code);
  const title = (j: IngestionJob) => data.titles[j.bookId] ?? null;
  const actual = (j: IngestionJob): string => {
    const cost = formatMoney(j.actual.micros / 1_000_000, j.estimate?.money.currency ?? data.currency);
    if (!j.estimate) return messages.jobActual(cost);
    const m = j.estimate.money;
    return messages.jobActualOfEstimate(cost, formatMoneyRange(m.low, m.high, m.currency));
  };
</script>

{#snippet heading(j: IngestionJob)}
  {@const t = title(j)}
  <h3 id="job-{j.id}">
    {#if t}<span translate="no" {...bookLang(t.language)}>{t.title}</span>{:else}{messages.jobPrivateBook}{/if}
  </h3>
  <p>{what(j)} · {messages.jobState[j.state] ?? j.state}</p>
{/snippet}

{#snippet bookName(j: IngestionJob)}
  {@const t = title(j)}
  <span class="visually-hidden"> ({t ? t.title : messages.jobPrivateBook}, {what(j)})</span>
{/snippet}

<svelte:head><title>{messages.adminJobs}</title></svelte:head>

<div class="narrow">
  <h1>{messages.adminJobs}</h1>
  <p>{messages.jobsIntro}</p>

  {#if form?.message}<Alert>{form.message}</Alert>{/if}
  {#if form?.notice}<Alert tone="info">{form.notice}</Alert>{/if}

  <h2>{messages.jobsWaiting}</h2>
  {#if data.waiting.length === 0}
    <p>{messages.jobsWaitingNone}</p>
  {/if}
  {#if searchShown.length > 1}
    <form method="POST" action="?/approveShown">
      {#each searchShown as j (j.id)}<input type="hidden" name="job" value="{j.id}:{j.preview!.revision}" />{/each}
      <Button>{messages.jobsApproveAllEmbed(searchShown.length)}</Button>
    </form>
  {/if}
  {#each data.waiting as j (j.id)}
    <section class="card" aria-labelledby="job-{j.id}">
      {@render heading(j)}
      {#if j.estimate}
        {@const e = j.estimate}
        <p>{messages.jobEstimate(formatMoneyRange(e.money.low, e.money.high, e.money.currency))}</p>
        <p>
          {messages.jobCalls(e.calls.low, e.calls.high)} · {messages.jobDuration(
            e.durationSeconds.low,
            e.durationSeconds.high,
          )}
        </p>
        <p>{messages.jobTokens(e.tokensIn.low, e.tokensIn.high, e.tokensOut.low, e.tokensOut.high)}</p>
        {#if e.unknownPrices.length > 0}<Alert>{messages.jobUnknownPrices}</Alert>{/if}
        {#if e.notConfigured.length > 0}<Alert>{messages.jobNotConfigured}</Alert>{/if}
      {/if}
      {#if !j.preview}
        <Alert>{messages.jobNoPreview}</Alert>
      {:else}
        {@const remote = j.preview.destinations.filter((d) => !d.local)}
        {#if remote.length > 0}
          <p class="sends">{messages.jobSendsText}</p>
          <ul class="sends">
            {#each remote as d (`${d.role}-${d.providerId}-${d.modelId}`)}
              <li>
                <span translate="no">{d.provider ?? ""}</span> (<span translate="no">
                  {d.model}
                </span>){messages.jobSendsFor(messages.aiRole[d.role] ?? d.role, d.fallback)}
              </li>
            {/each}
          </ul>
        {:else}
          <p>{messages.jobStaysLocal}</p>
        {/if}
      {/if}
      <form method="POST" action="?/approve">
        <input type="hidden" name="id" value={j.id} />
        <input type="hidden" name="revision" value={j.preview?.revision ?? ""} />
        <div class="field">
          <label for="ceiling-{j.id}">{messages.jobCeiling}{@render bookName(j)}</label>
          <p class="hint" id="ceiling-{j.id}-hint">
            {messages.jobCeilingHint(j.estimate?.money.currency ?? data.currency)}
          </p>
          <input
            id="ceiling-{j.id}"
            name="ceiling"
            type="number"
            min="0"
            step="0.01"
            inputmode="decimal"
            aria-describedby="ceiling-{j.id}-hint"
          />
        </div>
        <div class="row">
          {#if j.preview}<Button>{messages.jobApprove}{@render bookName(j)}</Button>{/if}
          <Button variant="quiet" formaction="?/cancel">{messages.jobCancel}{@render bookName(j)}</Button>
        </div>
      </form>
    </section>
  {/each}

  <h2>{messages.jobsRunning}</h2>
  {#if data.active.length === 0}
    <p>{messages.jobsRunningNone}</p>
  {/if}
  {#each data.active as j (j.id)}
    <section class="card" aria-labelledby="job-{j.id}">
      {@render heading(j)}
      {#if j.progress.total > 0}
        <p>{messages.jobProgress(j.progress.done, j.progress.total)}</p>
        <progress
          max={j.progress.total}
          value={j.progress.done}
          aria-label={messages.jobProgress(j.progress.done, j.progress.total)}
        ></progress>
      {/if}
      {#if j.autoApproved}<p>{messages.jobAuto}</p>{/if}
      <form method="POST" action="?/cancel">
        <input type="hidden" name="id" value={j.id} />
        <Button variant="quiet">{messages.jobCancel}{@render bookName(j)}</Button>
      </form>
    </section>
  {/each}

  <h2>{messages.jobsRecent}</h2>
  {#if data.done.length === 0}
    <p>{messages.jobsRecentNone}</p>
  {:else}
    <ul class="done">
      {#each data.done as j (j.id)}
        {@const t = title(j)}
        <li>
          <strong>
            {#if t}<span translate="no" {...bookLang(t.language)}>{t.title}</span>{:else}{messages.jobPrivateBook}{/if}
          </strong>
          · {what(j)} · {messages.jobState[j.state] ?? j.state}
          {#if j.finishedAt}· {messages.jobFinished(formatDate(j.finishedAt))}{/if}
          <br />{actual(j)}
          {#if j.error}<br />{messages.jobError(errorText(j.error.code))}{/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  h2 {
    font-size: 1.25rem;
    margin-block: 2rem 0.5rem;
  }
  h3 {
    font-size: 1.1rem;
    margin-block: 0 0.25rem;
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
  p.sends {
    font-weight: 600;
    margin-block-end: 0.25rem;
  }
  ul.sends {
    margin-block: 0 0.75rem;
    padding-inline-start: 1.25rem;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  label {
    font-weight: 600;
  }
  .hint {
    margin: 0;
    color: var(--muted);
    font-size: 0.9rem;
  }
  input {
    font: inherit;
    min-block-size: 2.75rem;
    padding-inline: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--surface);
    color: var(--text);
    max-inline-size: 12rem;
  }
  progress {
    inline-size: 100%;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin-block-start: 0.75rem;
  }
  .done {
    padding-inline-start: 1.25rem;
  }
  .done li {
    margin-block-end: 0.75rem;
  }
</style>
