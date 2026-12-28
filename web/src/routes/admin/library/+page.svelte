<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Library settings (SRV-41) and the bundled sample books. -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import { formatBytes } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";

  let { data, form: result } = $props();
  const form = $derived(
    result as { message?: string; saved?: boolean; sample?: { bookId: string; message: string } } | null,
  );
  const s = $derived(data.settings);
</script>

<svelte:head><title>{messages.adminLibrary}</title></svelte:head>

<div class="narrow">
  <h1>{messages.adminLibrary}</h1>

  {#if form?.message}<Alert>{form.message}</Alert>{/if}
  {#if form?.saved}<Alert tone="info">{messages.settingsSaved}</Alert>{/if}

  <!-- defaultValue, not value: a figure typed before scripts load survives hydration. -->
  <form method="POST" action="?/save">
    <label class="check">
      <input type="checkbox" name="membersMayAdd" defaultChecked={s.membersMayAdd} />
      {messages.settingsMembersMayAdd}
    </label>
    <div>
      <label class="check">
        <input type="checkbox" name="aiCheck" defaultChecked={s.aiCheck} aria-describedby="ai-check-hint" />
        {messages.settingsAiCheck}
      </label>
      <span id="ai-check-hint" class="help">{messages.settingsAiCheckHint}</span>
      <a class="help" href="/admin/ai#role-extract">{messages.settingsAiCheckLink}</a>
    </div>
    <label>
      {messages.settingsUploadLimit}
      <input
        name="uploadLimitMb"
        type="number"
        min="0"
        step="1"
        defaultValue={s.uploadLimitMb}
        required
        aria-describedby="upload-hint"
      />
      <span id="upload-hint" class="help">{messages.settingsUploadLimitHint(formatBytes(s.maxUploadBytes))}</span>
    </label>
    <label>
      {messages.settingsQuota}
      <input
        name="privateQuotaMb"
        type="number"
        min="0"
        step="1"
        defaultValue={s.privateQuotaMb}
        required
        aria-describedby="quota-hint"
      />
      <span id="quota-hint" class="help">{messages.settingsQuotaHint}</span>
    </label>
    <label>
      {messages.settingsWarn}
      <input name="freeSpaceWarningGb" type="number" min="0" step="0.1" defaultValue={s.freeSpaceWarningGb} required />
    </label>
    <Button>{messages.settingsSave}</Button>
  </form>

  {#if data.samples.length > 0}
    <h2>{messages.samplesTitle}</h2>
    {#if form?.sample}
      <Alert tone="info">{form.sample.message} <a href="/books/{form.sample.bookId}">{messages.sampleOpen}</a></Alert>
    {/if}
    <ul class="samples">
      {#each data.samples as sample (sample.id)}
        <li>
          <span>{sample.title}, {sample.authors.join(", ")} ({sample.firstPublished})</span>
          <form method="POST" action="?/sample">
            <input type="hidden" name="id" value={sample.id} />
            <Button variant="quiet">
              {messages.sampleAddButton}<span class="visually-hidden"> {sample.title}</span>
            </Button>
          </form>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  h2 {
    font-size: 1.1rem;
    margin-block: 1.5rem 0.5rem;
  }
  label {
    display: flex;
    flex-direction: column;
    font-weight: 600;
  }
  .check {
    flex-direction: row;
    gap: 0.5rem;
    align-items: center;
  }
  .help {
    font-weight: normal;
  }
  input[type="number"] {
    font: inherit;
    font-weight: normal;
    min-block-size: 2.75rem;
    padding-inline: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--surface);
    color: var(--text);
  }
  input[type="checkbox"] {
    inline-size: 1.25rem;
    block-size: 1.25rem;
  }
  .samples {
    list-style: none;
    padding: 0;
  }
  .samples li {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }
  .samples form {
    margin: 0;
  }
</style>
