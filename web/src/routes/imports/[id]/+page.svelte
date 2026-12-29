<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The preflight report (WEB-15, LIB-23, library-and-import §6.2). Everything is in one form that works
     before scripts load; nothing is on a shelf until "Add to the shelf". -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import MetadataFields from "#lib/components/MetadataFields.svelte";
  import TextField from "#lib/components/TextField.svelte";
  import { formatBytes } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";

  let { data, form: result } = $props();
  const form = $derived(result as { message?: string; fields?: Record<string, string>; saved?: boolean } | null);
  const record = $derived(data.record);
  const report = $derived(record.report);
  const m = $derived(report?.metadata);
  const fields = $derived(form?.fields ?? {});
  const roles = ["front", "body", "part", "back", "notes"];
  // The units the text will have after the reader's choices, not the raw detection (LIB-23).
  const unitsApplied = $derived((report?.structure.units ?? 0) > 0);
  const chosenLabel = $derived(
    report?.profile.available.find((p) => p.id === report.profile.profileId)?.label ?? messages.profileNone,
  );
</script>

<svelte:head>
  <title>{messages.preflightTitle}</title>
  {#if record.status === "received" || record.status === "converting"}
    <meta http-equiv="refresh" content="2" />
  {/if}
</svelte:head>

<h1>{messages.preflightTitle}</h1>

{#if record.status === "received" || record.status === "converting"}
  <p role="status">{messages.preflightConverting}</p>
{:else if record.status === "failed"}
  <Alert>{messages.preflightFailed} {record.error?.message ?? ""}</Alert>
  <p><a href="/add">{messages.addBooks}</a></p>
{:else if !report || !m}
  <p>{messages.preflightGone(record.status)}</p>
  <p><a href="/">{messages.backToLibrary}</a></p>
{:else}
  <p>{messages.preflightIntro}</p>
  {#if form?.message}<Alert>{form.message}</Alert>{/if}
  {#if form?.saved}<Alert tone="info">{messages.bookSaved}</Alert>{/if}

  <section aria-labelledby="source">
    <h2 id="source">{messages.preflightSource}</h2>
    <p>
      {record.fileName} · {report.source.format.toUpperCase()} · {formatBytes(report.source.size)} ·
      {report.source.converter.id}
      {report.source.converter.version}
    </p>
    {#if report.source.duplicates.length > 0}
      <p>
        {messages.preflightDuplicates}
        {#each report.source.duplicates as id (id)}<a href="/books/{id}">{messages.addOpenExisting}</a>
        {/each}
      </p>
    {/if}
  </section>

  {#if report.warnings.length > 0}
    <section aria-labelledby="warnings">
      <h2 id="warnings">{messages.preflightWarnings}</h2>
      <ul>
        {#each report.warnings as w, i (i)}<li>{w.message}</li>{/each}
      </ul>
    </section>
  {/if}

  <form method="POST" action="?/save" class="report">
    <input type="hidden" name="revision" value={report.revision} />

    <fieldset>
      <legend>{messages.preflightDetails}</legend>
      <MetadataFields {m} {fields} />
    </fieldset>

    <fieldset>
      <legend>{messages.preflightCover}</legend>
      {#if report.cover.current}
        <!-- A re-import: the book's cover stays unless another is picked. -->
        <label>
          <input type="radio" name="cover" value="keep" checked={report.cover.chosen === "keep"} />
          {messages.coverKeep}
        </label>
      {/if}
      {#if report.cover.source}
        <label>
          <input type="radio" name="cover" value="source" checked={report.cover.chosen === "source"} />
          {messages.coverSource}
        </label>
      {/if}
      {#if report.cover.source || report.cover.current}
        <label>
          <input type="radio" name="cover" value="generated" checked={report.cover.chosen === "generated"} />
          {messages.coverGenerated}
        </label>
      {:else}
        <p>{messages.coverNone}</p>
      {/if}
    </fieldset>

    <fieldset>
      <legend>{messages.preflightRights}</legend>
      {#if data.admin}
        <label>
          {messages.preflightRights}
          <select name="rightsLabel">
            <option value="user-supplied" selected={report.rights.label === "user-supplied"}>
              {messages.rightsUser}
            </option>
            <option value="public-domain" selected={report.rights.label === "public-domain"}>
              {messages.rightsPublicDomain}
            </option>
          </select>
        </label>
        <TextField name="rightsSource" label={messages.rightsSource} value={report.rights.source ?? ""} />
        <TextField name="rightsNote" label={messages.rightsNote} value={report.rights.note ?? ""} />
      {:else}
        <p>{report.rights.label === "public-domain" ? messages.rightsPublicDomain : messages.rightsUser}</p>
      {/if}
    </fieldset>

    <fieldset>
      <legend>{messages.preflightProfile}</legend>
      <p>
        {report.profile.profileId
          ? messages.profileProposed(chosenLabel, report.profile.confidence)
          : messages.profileNoneProposed}
        {report.profile.note}
      </p>
      {#if report.profile.signals.length > 0}
        <details>
          <summary>{messages.profileSignals}</summary>
          <ul>
            {#each report.profile.signals as s, i (i)}
              <li>{report.profile.available.find((p) => p.id === s.profileId)?.label ?? s.profileId}: {s.name}</li>
            {/each}
          </ul>
        </details>
      {/if}
      <label>
        {messages.preflightProfile}
        <select name="profileId">
          <option value="" selected={report.profile.chosen.profileId === null}>{messages.profileNone}</option>
          {#each report.profile.available as p (p.id)}
            <option value={p.id} selected={report.profile.chosen.profileId === p.id}>{p.label}</option>
          {/each}
        </select>
      </label>
      <label>
        {messages.policyLabel}
        <select name="policy">
          <option value="progressive" selected={report.profile.chosen.policy === "progressive"}>
            {messages.policyProgressive}
          </option>
          <option value="open" selected={report.profile.chosen.policy === "open"}>{messages.policyOpen}</option>
          {#if unitsApplied}
            <option value="per-unit" selected={report.profile.chosen.policy === "per-unit"}>
              {messages.policyPerUnit}
            </option>
          {/if}
        </select>
      </label>
    </fieldset>

    {#if report.structure.list.length > 0 || !report.structure.accepted}
      <fieldset>
        <legend>{messages.preflightUnits}</legend>
        <input type="hidden" name="unitsShown" value="1" />
        <p class="hint">{messages.unitsHint}</p>
        <label>
          <input type="checkbox" name="unitsAccept" checked={report.structure.accepted} />
          {messages.unitsKeep}
        </label>
        {#if report.structure.list.length === 0}
          <p class="hint">{messages.unitsNone}</p>
        {:else}
          <details>
            <summary>{messages.unitsList(report.structure.list.length)}</summary>
            <ol class="units">
              {#each report.structure.list as u (u.startKey)}
                <li>
                  <label>
                    <input type="checkbox" name="unitStart" value={u.startKey} checked />
                    {messages.unitStart(u.label, u.kind, u.text)}
                  </label>
                </li>
              {/each}
            </ol>
          </details>
        {/if}
      </fieldset>
    {/if}

    <fieldset>
      <legend>{messages.preflightSections}</legend>
      <p class="hint">{messages.sectionsHint}</p>
      {#if report.aiCheck}
        <p class="hint">
          {#if report.aiCheck.sections > 0}
            {messages.aiCheckDone(report.aiCheck.sections, report.aiCheck.changed)}
          {/if}
          {#if report.aiCheck.stopped}{messages.aiCheckStopped(report.aiCheck.stopped)}{/if}
        </p>
      {/if}
      <ol class="sections">
        {#each report.sections as s (s.key)}
          <li class:excluded={s.excluded}>
            <p class="stitle">
              {s.title ?? `#${s.ordinal + 1}`} <span class="hint">{messages.sectionWords(s.words)}</span>
            </p>
            {#if s.preselectedExclusion}<p class="hint">{s.preselectedExclusion}</p>{/if}
            {#if s.aiCheck === "changed" || s.aiCheck === "unsure"}
              <p class="hint">{messages.sectionAi(s.reason)}</p>
            {/if}
            <div class="controls">
              <label>
                {messages.sectionRole}
                <select name="role:{s.key}">
                  {#each roles as r (r)}<option value={r} selected={s.role === r}>
                      {messages.roleNames[r]}
                    </option>{/each}
                </select>
              </label>
              <label>
                <input type="checkbox" name="exclude:{s.key}" checked={s.excluded} />
                {messages.sectionExclude}
              </label>
              {#if s.ordinal > 0}
                <label>
                  <input type="checkbox" name="merge:{s.key}" checked={s.mergeWithPrevious} />
                  {messages.sectionMerge}
                </label>
              {/if}
              {#if s.splitAt}<input type="hidden" name="split" value={s.splitAt} />{/if}
              {#each s.splitPoints as sp (sp.blockKey)}
                <label>
                  <input type="checkbox" name="split" value={sp.blockKey} />
                  {messages.sectionSplit} “{sp.text}”
                </label>
              {/each}
            </div>
          </li>
        {/each}
      </ol>
    </fieldset>

    {#if report.txt}
      <section aria-labelledby="txt">
        <h2 id="txt">{messages.preflightTxt}</h2>
        <p>{messages.preflightTxtSummary(report.txt.encoding, report.txt.paragraphs, report.txt.headings.length)}</p>
      </section>
    {/if}

    {#if report.reimport}
      <section aria-labelledby="reimport">
        <h2 id="reimport">{messages.preflightReimport}</h2>
        <ul>
          {#each Object.entries(report.reimport.blocks) as [k, v] (k)}<li>{k}: {v}</li>{/each}
          {#each Object.entries(report.reimport.anchors) as [k, v] (k)}<li>
              {messages.preflightAnchorCount(k, v)}
            </li>{/each}
        </ul>
      </section>
    {/if}

    <div class="actions">
      <!-- Save comes first, so pressing Enter in a field saves rather than confirms. -->
      <Button variant="quiet">{messages.preflightSave}</Button>
      <Button formaction="?/confirm">{messages.preflightConfirm}</Button>
      <Button variant="quiet" formaction="?/cancel" formnovalidate>{messages.preflightCancel}</Button>
    </div>
  </form>
{/if}

<style>
  h2 {
    font-size: 1.1rem;
    margin-block: 1.25rem 0.25rem;
  }
  .report {
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
    margin-block: 1rem;
  }
  fieldset {
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    display: flex;
    flex-direction: column;
    gap: 1rem;
    background: var(--surface);
  }
  legend {
    font-weight: 700;
  }
  .hint {
    color: var(--muted);
    font-size: 0.9rem;
    margin: 0;
  }
  input:not([type="radio"], [type="checkbox"]),
  select {
    font: inherit;
    min-block-size: 2.75rem;
    padding-inline: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--surface);
    color: var(--text);
  }
  fieldset > label,
  .controls label {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
    min-block-size: 2rem;
  }
  .sections {
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .sections li {
    border-block-end: 1px solid var(--border);
    padding-block-end: 0.5rem;
  }
  .excluded .stitle {
    text-decoration: line-through;
  }
  .stitle {
    margin: 0 0 0.25rem;
    font-weight: 600;
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1rem;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
  }
</style>
