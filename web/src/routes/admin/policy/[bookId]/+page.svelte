<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- One book's content and voice policy (WEB-48), with its people behind a spoiler warning (SRV-44). -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import { messages } from "#lib/messages.ts";
  import type { PolicyClassification, PolicyContributor, PolicyPerson } from "#lib/types.ts";

  let { data, form: result } = $props();
  const form = $derived(
    result as { message?: string; saved?: boolean; people?: PolicyPerson[]; contributors?: PolicyContributor[] } | null,
  );
  const own = $derived(data.book.policy);
  // Someone who appears in the book may be invented; whoever made the book is not.
  const kinds = Object.keys(messages.policyRealPerson);
  const described = (c: { realPerson: string; policyRole: string | null }): string =>
    [messages.policyRealPerson[c.realPerson], c.policyRole && messages.policyRoles[c.policyRole]]
      .filter(Boolean)
      .join(", ");
</script>

<svelte:head><title>{messages.policyBookTitle(data.book.title)}</title></svelte:head>

{#snippet classify(field: string, id: string, name: string, c: PolicyClassification, options: string[], note: string)}
  <form method="POST" action="?/classify" class="person">
    <input type="hidden" name={field} value={id} />
    <p>
      <strong translate="no">{name}</strong>
      {#if note}<span class="hint">{note}</span>{/if}
      {#if c.also}<span class="hint">{messages.policyAlso(c.also.map(described))}</span>{/if}
      {#if c.source === "default"}<span class="hint">{messages.policyUnconfirmed}</span>{/if}
    </p>
    <div class="fields">
      <select name="realPerson" aria-label={messages.policyClassify(name)}>
        {#each options as k (k)}
          <option value={k} selected={c.realPerson === k}>{messages.policyRealPerson[k]}</option>
        {/each}
      </select>
      <select name="policyRole" aria-label={messages.policyRole(name)}>
        {#each Object.entries(messages.policyRoles) as [k, label] (k)}
          <option value={k} selected={(c.policyRole ?? "") === k}>{label}</option>
        {/each}
      </select>
      <Button variant="quiet">{messages.policySave}<span class="visually-hidden"> ({name})</span></Button>
    </div>
  </form>
{/snippet}

<div class="narrow">
  <p><a href="/admin/policy">{messages.policyBack}</a></p>
  <h1>{messages.policyBookTitle(data.book.title)}</h1>
  <p>{messages.policyBookIntro}</p>

  {#if form?.message}<Alert>{form.message}</Alert>{/if}
  {#if form?.saved}<Alert tone="info">{messages.policySaved}</Alert>{/if}

  <form method="POST" action="?/save">
    <h2>{messages.policyVoices}</h2>
    <label class="check">
      <input type="checkbox" name="profileDisabled" defaultChecked={own.profileDisabled} />
      {messages.policyBookProfileOff}
    </label>
    <fieldset>
      <legend>{messages.policyVoicesOff}</legend>
      {#each data.library.options.identities as id (id)}
        <label class="check">
          <input type="checkbox" name="identity" value={id} defaultChecked={own.disabledIdentities.includes(id)} />
          <span>
            {messages.policyIdentities[id] ?? id}
            {#if data.library.disabledIdentities.includes(id)}
              <span class="hint">{messages.policyByLibrary}</span>
            {/if}
          </span>
        </label>
      {/each}
    </fieldset>
    <fieldset>
      <legend>{messages.policyStancesOff}</legend>
      {#each data.library.options.stances as id (id)}
        <label class="check">
          <input type="checkbox" name="stance" value={id} defaultChecked={own.disabledStances.includes(id)} />
          <span>
            {messages.convStances[id] ?? id}
            {#if data.library.disabledStances.includes(id)}<span class="hint">{messages.policyByLibrary}</span>{/if}
          </span>
        </label>
      {/each}
    </fieldset>

    <h2>{messages.policyRealPeople}</h2>
    <label class="check">
      <input type="checkbox" name="livingFirstPersonOff" defaultChecked={own.livingFirstPersonOff} />
      <span>
        {messages.policyBookLivingOff}
        {#if !data.library.livingFirstPerson}<span class="hint">{messages.policyByLibrary}</span>{/if}
      </span>
    </label>
    <fieldset aria-describedby="sensitive-hint">
      <legend>{messages.policyBookSensitive}</legend>
      <label class="check">
        <input type="checkbox" name="accusedEnabled" defaultChecked={own.accusedEnabled} />
        {messages.policyBookAccused}
      </label>
      <label class="check">
        <input type="checkbox" name="perpetratorEnabled" defaultChecked={own.perpetratorEnabled} />
        {messages.policyBookPerpetrator}
      </label>
      <p class="hint" id="sensitive-hint">{messages.policyBookSensitiveHint}</p>
    </fieldset>
    <p class="hint">{messages.policyNever}</p>
    <Button>{messages.policySave}</Button>
  </form>

  <h2 id="people">{messages.policyPeople}</h2>
  {#if !form?.people}
    <p>{messages.policySpoilerWarning}</p>
    <form method="POST" action="?/reveal">
      <Button variant="quiet">{messages.policySpoilerShow}</Button>
    </form>
  {:else}
    <h3>{messages.policyContributors}</h3>
    <p class="hint">{messages.policyContributorHint}</p>
    {#each form.contributors ?? [] as c (`${c.contributorId}-${c.role}`)}
      {@render classify(
        "contributor",
        c.contributorId,
        c.name,
        c,
        kinds.filter((k) => k !== "none"),
        messages.policyContributorRole[c.role] ?? c.role,
      )}
    {/each}
    <h3>{messages.policyPeople}</h3>
    {#each form.people as x (x.id)}
      {@render classify("person", x.id, x.name, x, kinds, "")}
    {:else}
      <p>{messages.policyNoPeople}</p>
    {/each}
  {/if}
</div>

<style>
  h2 {
    font-size: 1.1rem;
    margin-block: 1.5rem 0.5rem;
  }
  h3 {
    font-size: 1rem;
    margin-block: 1rem 0.25rem;
  }
  fieldset {
    border: 0;
    padding: 0;
    margin: 0 0 1rem;
  }
  legend {
    padding: 0;
    margin-block-end: 0.5rem;
    font-weight: 600;
  }
  .check {
    display: flex;
    gap: 0.5rem;
    align-items: flex-start;
    margin-block-end: 0.75rem;
  }
  input[type="checkbox"] {
    inline-size: 1.25rem;
    block-size: 1.25rem;
    flex: none;
  }
  .hint {
    color: var(--muted);
    font-size: 0.9rem;
  }
  .person {
    border-block-start: 1px solid var(--border);
    padding-block: 0.75rem;
  }
  .person p {
    margin-block: 0 0.5rem;
  }
  .fields {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }
  select {
    min-block-size: 2.75rem;
    max-inline-size: 100%;
    font: inherit;
  }
</style>
