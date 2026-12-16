<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- An importer job: waiting (the page refreshes itself, scripts or not), or why it failed. -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import { messages } from "#lib/messages.ts";

  let { data } = $props();
  const job = $derived(data.job);
  const waiting = $derived(job.status === "queued" || job.status === "fetching");
</script>

<svelte:head>
  <title>{messages.jobTitle}</title>
  {#if waiting}<meta http-equiv="refresh" content="2" />{/if}
</svelte:head>

<div class="narrow">
  <h1>{messages.jobTitle}</h1>
  {#if job.title}<p class="title">{job.title}</p>{/if}
  {#if waiting}
    <p role="status">{messages.jobWaiting(data.sourceName)}</p>
    <a href="/add/{job.source}/jobs/{job.id}">{messages.jobReload}</a>
  {:else if job.error?.code === "import.duplicate" && job.existingBookId}
    <Alert tone="info">
      {messages.jobDuplicate} <a href="/books/{job.existingBookId}">{messages.jobOpenBook}</a>
    </Alert>
  {:else}
    <Alert>{messages.jobFailed} {job.error?.message ?? ""}</Alert>
  {/if}
  <p><a href="/add/{job.source}">{messages.jobBackToSearch}</a></p>
</div>

<style>
  .title {
    font-weight: 600;
  }
</style>
