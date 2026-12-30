<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Licences of the bundled reading fonts (D-ENG-4), as plain text. -->
<script lang="ts">
  import { messages } from "#lib/messages.ts";

  let { data } = $props();
</script>

<svelte:head><title>{messages.settingsFontLicences}</title></svelte:head>

<h1>{messages.settingsFontLicences}</h1>
<p>{messages.fontLicencesIntro}</p>
<p><a href="/_app/third-party-licences.txt" data-sveltekit-reload>{messages.thirdPartyLicences}</a></p>
{#each data.fonts as f (f.id)}
  <section aria-labelledby="font-{f.id}">
    <h2 id="font-{f.id}">{f.label}</h2>
    <pre>{f.licence}</pre>
  </section>
{/each}

<style>
  pre {
    white-space: pre-wrap;
    font-size: 0.85rem;
    border: 1px solid var(--border);
    padding: 1rem;
    max-block-size: 20rem;
    overflow: auto;
  }
</style>
