<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { page } from "$app/state";
  import { messages } from "#lib/messages.ts";
</script>

<svelte:head><title>{page.status === 404 ? messages.notFoundTitle : messages.errorTitle}</title></svelte:head>

<h1>{page.status === 404 ? messages.notFoundTitle : messages.errorTitle}</h1>
<p>{page.status === 404 ? messages.notFound : page.error?.message}</p>
<p><a href="/">{messages.backToLibrary}</a></p>
