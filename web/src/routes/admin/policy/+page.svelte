<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Content and voice policy (WEB-48): what the whole library allows, and a way in to each book's own. -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import { bookLang } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";

  let { data, form: result } = $props();
  const form = $derived(result as { message?: string; saved?: boolean } | null);
  const p = $derived(data.policy);
</script>

<svelte:head><title>{messages.adminPolicy}</title></svelte:head>

<div class="narrow">
  <h1>{messages.adminPolicy}</h1>
  <p>{messages.policyIntro}</p>

  {#if form?.message}<Alert>{form.message}</Alert>{/if}
  {#if form?.saved}<Alert tone="info">{messages.policySaved}</Alert>{/if}

  <form method="POST">
    <h2>{messages.policyVoices}</h2>
    <fieldset>
      <legend>{messages.policyVoicesOff}</legend>
      {#each p.options.identities as id (id)}
        <label class="check">
          <input type="checkbox" name="identity" value={id} defaultChecked={p.disabledIdentities.includes(id)} />
          {messages.policyIdentities[id] ?? id}
        </label>
      {/each}
    </fieldset>
    <fieldset>
      <legend>{messages.policyStancesOff}</legend>
      {#each p.options.stances as id (id)}
        <label class="check">
          <input type="checkbox" name="stance" value={id} defaultChecked={p.disabledStances.includes(id)} />
          {messages.convStances[id] ?? id}
        </label>
      {/each}
    </fieldset>
    <fieldset aria-describedby="profiles-hint">
      <legend>{messages.policyProfilesOff}</legend>
      {#each p.options.profiles as x (x.id)}
        <label class="check">
          <input type="checkbox" name="profile" value={x.id} defaultChecked={p.disabledProfiles.includes(x.id)} />
          {x.label}
        </label>
      {/each}
      <p class="hint" id="profiles-hint">{messages.policyProfilesHint}</p>
    </fieldset>

    <h2>{messages.policyRealPeople}</h2>
    <label class="check">
      <input
        type="checkbox"
        name="livingFirstPerson"
        defaultChecked={p.livingFirstPerson}
        aria-describedby="living-hint"
      />
      {messages.policyLiving}
    </label>
    <p class="hint" id="living-hint">{messages.policyLivingHint}</p>
    <p class="hint">{messages.policyNever}</p>

    <h2>{messages.policyOutside}</h2>
    <label class="check">
      <input type="checkbox" name="outsideKnowledge" defaultChecked={p.outsideKnowledge} />
      {messages.policyOutsideGeneral}
    </label>
    <label class="check">
      <input type="checkbox" name="outsideInArguments" defaultChecked={p.outsideInArguments} />
      {messages.policyOutsideArguments}
    </label>
    <label class="check">
      <input type="checkbox" name="outsideInExplanations" defaultChecked={p.outsideInExplanations} />
      {messages.policyOutsideExplanations}
    </label>

    <h2>{messages.policyCrisis}</h2>
    <label class="field">
      <span>{messages.policyCrisisLabel}</span>
      <textarea
        name="crisisResources"
        rows="4"
        maxlength="2000"
        aria-describedby="crisis-hint"
        value={p.crisisResources}></textarea>
    </label>
    <p class="hint" id="crisis-hint">{messages.policyCrisisHint}</p>
    <Button>{messages.policySave}</Button>
  </form>

  <h2>{messages.policyBooks}</h2>
  <p>{messages.policyBooksHint}</p>
  {#if data.truncated}<p>{messages.knowledgeTruncated}</p>{/if}
  {#if data.books.length === 0}
    <p>{messages.policyNoBooks}</p>
  {:else}
    <ul class="books">
      {#each data.books as b (b.id)}
        <li><a href="/admin/policy/{b.id}" translate="no" {...bookLang(b.language)}>{b.title}</a></li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  h2 {
    font-size: 1.1rem;
    margin-block: 1.5rem 0.5rem;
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
    margin-block: 0 0.75rem;
  }
  .field {
    display: grid;
    gap: 0.25rem;
  }
  textarea {
    inline-size: 100%;
    box-sizing: border-box;
    font: inherit;
  }
  .books {
    padding-inline-start: 1.25rem;
  }
  .books a {
    min-block-size: 2.75rem;
    display: inline-flex;
    align-items: center;
  }
</style>
