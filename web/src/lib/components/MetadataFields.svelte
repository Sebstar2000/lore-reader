<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The editable book metadata (LIB-28 to LIB-31), shared by the preflight report and the book page. Each
     field says where its value came from. Read back by #lib/metadata-form.ts. -->
<script lang="ts">
  import TextField from "#lib/components/TextField.svelte";
  import { provenanceLabel } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";
  import type { BookMetadataFields } from "#lib/types.ts";

  let {
    m,
    fields = {},
  }: {
    m: BookMetadataFields & { contributors: { name: string; role: string }[] };
    fields?: Record<string, string>;
  } = $props();
  const contributorRoles = ["author", "translator", "editor", "illustrator", "contributor"];
  const prov = (k: string): string | undefined => provenanceLabel(m.provenance[k]) || undefined;
</script>

<TextField
  name="title"
  label={messages.fieldTitle}
  value={m.title}
  hint={prov("title")}
  error={fields["title"]}
  required
/>
<TextField
  name="subtitle"
  label={messages.fieldSubtitle}
  value={m.subtitle ?? ""}
  hint={prov("subtitle")}
  error={fields["subtitle"]}
/>
<div class="group">
  <span class="label">{messages.fieldContributors}</span>
  {#if prov("contributors")}<span class="hint">{prov("contributors")}</span>{/if}
  {#each [...m.contributors, { name: "", role: "author" }] as c, i (i)}
    <div class="pair">
      <label>
        <span class="sr">{messages.fieldContributorName(i + 1)}</span>
        <input name="contributorName{i}" value={c.name} aria-label={messages.fieldContributorName(i + 1)} />
      </label>
      <label>
        <span class="sr">{messages.fieldContributorRole(i + 1)}</span>
        <select name="contributorRole{i}" aria-label={messages.fieldContributorRole(i + 1)}>
          {#each contributorRoles as r (r)}
            <option value={r} selected={c.role === r}>{messages.roles[r]}</option>
          {/each}
        </select>
      </label>
    </div>
  {/each}
</div>
<TextField
  name="language"
  label={messages.fieldLanguage}
  value={m.language ?? ""}
  hint={[messages.fieldLanguageHint, prov("language")].filter(Boolean).join(" ")}
  error={fields["language"]}
/>
<div class="field">
  <label for="field-description">{messages.fieldDescription}</label>
  <textarea id="field-description" name="description" rows="4">{m.description ?? ""}</textarea>
</div>
<TextField
  name="publisher"
  label={messages.fieldPublisher}
  value={m.publisher ?? ""}
  hint={prov("publisher")}
  error={fields["publisher"]}
/>
<TextField
  name="originalPublished"
  label={messages.fieldOriginalPublished}
  value={m.originalPublished ?? ""}
  hint={messages.fieldDateHint}
  error={fields["originalPublished"]}
/>
<TextField
  name="editionDate"
  label={messages.fieldEditionDate}
  value={m.editionDate ?? ""}
  hint={messages.fieldDateHint}
  error={fields["editionDate"]}
/>
<TextField
  name="editionNote"
  label={messages.fieldEditionNote}
  value={m.editionNote ?? ""}
  error={fields["editionNote"]}
/>
<div class="field">
  <label for="field-subjects">{messages.fieldSubjects}</label>
  <p class="hint" id="field-subjects-hint">{messages.fieldSubjectsHint}</p>
  <!-- One per line: library subject headings often contain commas ("Philosophy, Ancient"). -->
  <textarea
    id="field-subjects"
    name="subjects"
    rows="3"
    aria-describedby="field-subjects-hint"
    aria-invalid={fields["subjects"] ? "true" : undefined}>{m.subjects.join("\n")}</textarea
  >
  {#if fields["subjects"]}<p class="error">{fields["subjects"]}</p>{/if}
</div>
<TextField name="seriesName" label={messages.fieldSeries} value={m.series?.name ?? ""} error={fields["series"]} />
<TextField
  name="seriesIndex"
  label={messages.fieldSeriesIndex}
  value={m.series?.index?.toString() ?? ""}
  inputmode="decimal"
  error={fields["index"]}
/>
<TextField
  name="workId"
  label={messages.fieldWorkId}
  value={m.workId ?? ""}
  hint={messages.fieldWorkIdHint}
  error={fields["workId"]}
/>
{#if m.identifiers.length > 0}
  <div class="group">
    <span class="label">{messages.identifiers}</span>
    <ul class="ids">
      {#each m.identifiers as id, i (i)}<li><span class="scheme">{id.scheme}</span> {id.value}</li>{/each}
    </ul>
  </div>
{/if}

<style>
  .field,
  .group {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .label,
  label[for="field-description"],
  label[for="field-subjects"] {
    font-weight: 600;
  }
  .hint {
    color: var(--muted);
    font-size: 0.9rem;
    margin: 0;
  }
  .pair {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }
  .pair label:first-child {
    flex: 1;
  }
  .pair input {
    inline-size: 100%;
  }
  .sr {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  input,
  select,
  textarea {
    font: inherit;
    min-block-size: 2.75rem;
    padding-inline: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--surface);
    color: var(--text);
  }
  .ids {
    margin: 0;
    padding-inline-start: 1.25rem;
  }
  .scheme {
    color: var(--muted);
  }
</style>
