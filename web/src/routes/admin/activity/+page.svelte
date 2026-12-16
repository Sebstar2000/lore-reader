<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The activity log (SRV-39a): metadata only, newest first, with the switch to turn it off. -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import { formatBytes } from "#lib/format.ts";
  import { dateLocale, messages } from "#lib/messages.ts";

  let { data, form: result } = $props();
  const form = $derived(result as { message?: string; saved?: boolean } | null);
  const when = (iso: string): string => new Date(iso).toLocaleString(dateLocale);
</script>

<svelte:head><title>{messages.adminActivity}</title></svelte:head>

<h1>{messages.adminActivity}</h1>
<p>{messages.activityIntro(data.retentionDays)}</p>
{#if form?.message}<Alert>{form.message}</Alert>{/if}

<form method="POST" action="?/toggle" class="row">
  <input type="hidden" name="enabled" value={data.enabled ? "false" : "true"} />
  <p>{data.enabled ? messages.activityOn : messages.activityOff}</p>
  <Button>{data.enabled ? messages.activityTurnOff : messages.activityTurnOn}</Button>
</form>

{#if data.enabled}
  {#if data.entries.length === 0}
    <p>{messages.activityEmpty}</p>
  {:else}
    <table>
      <thead>
        <tr>
          <th scope="col">{messages.activityWhen}</th>
          <th scope="col">{messages.activityWho}</th>
          <th scope="col">{messages.activityWhat}</th>
          <th scope="col">{messages.activityBook}</th>
        </tr>
      </thead>
      <tbody>
        {#each data.entries as e, i (i)}
          <tr>
            <td>{when(e.at)}</td>
            <td>{e.userName ?? messages.activityUnknownUser}</td>
            <td>
              {#if e.kind === "book-added"}
                {messages.activityAdded(e.shelf ?? "library")}
              {:else}
                {messages.activityRead(Math.round((e.durationSeconds ?? 0) / 60), e.medium ?? "reading")}
                {#if e.range}{messages.activityRange(e.range.fromPercent, e.range.toPercent)}{/if}
              {/if}
            </td>
            <td>
              {#if e.book.private}
                {messages.activityPrivateBook(formatBytes(e.book.sizeBytes))}
              {:else}
                <a href="/books/{e.book.id}">{e.book.title ?? messages.activityUntitled}</a>
              {/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
    {#if data.nextCursor}
      <p><a href="?cursor={encodeURIComponent(data.nextCursor)}">{messages.activityOlder}</a></p>
    {/if}
  {/if}
{/if}

<style>
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    align-items: center;
  }
  table {
    border-collapse: collapse;
    inline-size: 100%;
  }
  th,
  td {
    text-align: start;
    padding: 0.4rem 0.5rem;
    border-block-end: 1px solid var(--border);
    vertical-align: top;
  }
</style>
