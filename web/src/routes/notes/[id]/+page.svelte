<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Notes on a book the reader can no longer open (NOTE-40): the same notebook, without places in the text. -->
<script lang="ts">
  import NotebookPanel from "#lib/notebook/NotebookPanel.svelte";
  import { AnnotationStore } from "#lib/notebook/store.svelte.ts";
  import { SyncClient } from "#lib/sync/client.svelte.ts";
  import { messages } from "#lib/messages.ts";

  let { data } = $props();
  // svelte-ignore state_referenced_locally
  const store = new AnnotationStore(new SyncClient(data.ownerId), data.notebook.book.id);
  // svelte-ignore state_referenced_locally
  store.notebook = data.notebook;
</script>

<svelte:head><title>{messages.notesUnavailableTitle}</title></svelte:head>

<h1>{messages.notesUnavailableTitle}</h1>
<NotebookPanel {store} contentVersion="" focusId={null} ongo={() => {}} onreattach={() => {}} />
