<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The reader page: one reader component hosts the engine (WEB-18, WEB-I1). -->
<script lang="ts">
  import Reader from "#lib/reader/Reader.svelte";

  let { data } = $props();
</script>

<svelte:head><title>{data.book.title}</title></svelte:head>

<Reader
  book={data.book}
  manifest={data.manifest}
  sourceCodeUrl={data.meta.sourceCodeUrl}
  ownerId={data.ownerId}
  reading={data.reading}
/>
