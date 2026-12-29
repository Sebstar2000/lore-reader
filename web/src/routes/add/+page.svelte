<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Adding books (WEB-15): several files at once, each with its upload progress, then each book's preflight
     report. Without scripts the form posts to the page's action instead. -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import { messages } from "#lib/messages.ts";
  import { problemMessage } from "#lib/problem.ts";
  import type { ImportRecord, Problem } from "#lib/types.ts";

  let { data, form } = $props();

  interface Row {
    file: File;
    progress: number;
    state: "uploading" | "converting" | "ready" | "failed";
    importId: string | null;
    message: string | null;
    duplicateOf: string | null;
  }
  let rows = $state<Row[]>([]);
  let visibility = $state<"library" | "private">("library");

  function upload(row: Row, allowDuplicate: boolean): void {
    row.state = "uploading";
    row.progress = 0;
    row.message = null;
    row.duplicateOf = null;
    const q = new URLSearchParams({ fileName: row.file.name, visibility });
    if (allowDuplicate) q.set("allowDuplicate", "true");
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/v1/imports?${q}`);
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.setRequestHeader("accept", "application/json");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) row.progress = e.loaded / e.total;
    };
    xhr.onerror = () => {
      row.state = "failed";
      row.message = problemMessage({ status: 503, code: "server.unavailable", title: "" });
    };
    xhr.onload = () => {
      let body: unknown;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = undefined;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        row.progress = 1;
        row.importId = (body as ImportRecord).id;
        row.state = "converting";
        void poll(row);
        return;
      }
      const p = (body ?? { status: xhr.status, code: "server.unavailable", title: "" }) as Problem;
      row.state = "failed";
      row.message = p.code === "import.library-admins-only" ? messages.addAdminsOnly : problemMessage(p);
      row.duplicateOf = p.code === "import.duplicate" ? (p.bookId ?? null) : null;
    };
    xhr.send(row.file);
  }

  async function poll(row: Row): Promise<void> {
    for (;;) {
      const res = await fetch(`/api/v1/imports/${row.importId}`, { headers: { accept: "application/json" } });
      if (!res.ok) {
        row.state = "failed";
        row.message = problemMessage((await res.json()) as Problem);
        return;
      }
      const rec = (await res.json()) as ImportRecord;
      if (rec.status === "awaiting-confirmation") {
        row.state = "ready";
        return;
      }
      if (rec.status !== "received" && rec.status !== "converting") {
        row.state = "failed";
        row.message = rec.error?.message ?? messages.preflightGone(rec.status);
        return;
      }
      await new Promise((r) => setTimeout(r, 800));
    }
  }

  function onsubmit(e: SubmitEvent): void {
    e.preventDefault();
    const input = (e.currentTarget as HTMLFormElement).elements.namedItem("files") as HTMLInputElement;
    const files = [...(input.files ?? [])];
    if (files.length === 0) return;
    const added: Row[] = files.map((file) => ({
      file,
      progress: 0,
      state: "uploading",
      importId: null,
      message: null,
      duplicateOf: null,
    }));
    rows = [...rows, ...added];
    // Upload through the reactive copies, so progress shows as it changes.
    for (const r of rows.slice(-added.length)) upload(r, false);
    input.value = "";
  }
</script>

<svelte:head><title>{messages.addTitle}</title></svelte:head>

<div class="narrow">
  <h1>{messages.addTitle}</h1>
  <p>{messages.addIntro}</p>
  {#if data.sources.length > 0}
    <ul class="sources">
      {#each data.sources as s (s.id)}
        <li><a href="/add/{s.id}">{messages.addFromSource(s.displayName)}</a></li>
      {/each}
    </ul>
  {/if}

  {#if form?.message}<Alert>{form.message}</Alert>{/if}

  <form method="POST" enctype="multipart/form-data" {onsubmit}>
    <div class="field">
      <label for="files">{messages.addFiles}</label>
      <p class="hint" id="files-hint">{messages.addFilesHint}</p>
      <input
        id="files"
        name="files"
        type="file"
        multiple
        accept=".epub,.txt,application/epub+zip,text/plain"
        aria-describedby="files-hint"
        required
      />
    </div>
    <fieldset>
      <legend>{messages.addVisibility}</legend>
      <label>
        <input type="radio" name="visibility" value="library" bind:group={visibility} />
        {messages.addToLibrary}
      </label>
      <label>
        <input type="radio" name="visibility" value="private" bind:group={visibility} />
        {messages.addToPrivate}
      </label>
    </fieldset>
    <noscript>
      <label><input type="checkbox" name="allowDuplicate" /> {messages.addAnyway}</label>
      <p class="hint">{messages.addNoScriptLimit}</p>
    </noscript>
    <p class="hint">{messages.addAiNote}</p>
    <Button>{messages.addSubmit}</Button>
  </form>

  {#if rows.length > 0}
    <ul class="uploads" aria-live="polite">
      {#each rows as row, i (i)}
        <li>
          <span class="name">{row.file.name}</span>
          {#if row.state === "uploading"}
            <label class="progress">
              {messages.addUploading(row.file.name)}
              <progress max="1" value={row.progress}></progress>
            </label>
          {:else if row.state === "converting"}
            <span>{messages.addConverting}</span>
          {:else if row.state === "ready"}
            <a href="/imports/{row.importId}">{messages.addCheck(row.file.name)}</a>
          {:else}
            <span class="error">{messages.addFailed}: {row.message}</span>
            {#if row.duplicateOf}
              <a href="/books/{row.duplicateOf}">{messages.addOpenExisting}</a>
              <button type="button" class="link" onclick={() => upload(row, true)}>{messages.addAnyway}</button>
            {/if}
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  {#if form?.outcomes?.length}
    <ul class="uploads">
      {#each form.outcomes as o, i (i)}
        <li>
          <span class="name">{o.fileName}</span>
          {#if o.importId}
            <a href="/imports/{o.importId}">{messages.addCheck(o.fileName)}</a>
          {:else}
            <span class="error">{messages.addFailed}: {o.message}</span>
            {#if o.duplicateOf}<a href="/books/{o.duplicateOf}">{messages.addOpenExisting}</a>{/if}
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .sources {
    padding-inline-start: 1.25rem;
  }
  .sources a {
    min-block-size: 2.75rem;
    display: inline-flex;
    align-items: center;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  label[for="files"] {
    font-weight: 600;
  }
  .hint {
    margin: 0;
    color: var(--muted);
    font-size: 0.9rem;
  }
  fieldset {
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  fieldset label {
    min-block-size: 2rem;
  }
  .uploads {
    list-style: none;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .uploads li {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    padding: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--surface);
  }
  .name {
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .progress {
    display: flex;
    flex-direction: column;
  }
  progress {
    inline-size: 100%;
  }
  .error {
    color: var(--danger);
  }
  button.link {
    font: inherit;
    border: none;
    background: none;
    color: var(--accent);
    text-decoration: underline;
    cursor: pointer;
    padding: 0;
    align-self: start;
    min-block-size: 1.5rem;
  }
</style>
