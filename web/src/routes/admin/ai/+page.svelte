<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- AI providers (WEB-45): providers with write-only keys, the model for each role, and a Test per role.
     Every form works without scripts. Key fields are password inputs that the page never fills in (P5). -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import { formatDate, formatMoney } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";
  import type { AiModel, AiTestResult } from "#lib/types.ts";

  let { data, form: result } = $props();
  const form = $derived(
    result as {
      message?: string;
      notice?: string;
      test?: AiTestResult;
      bindRole?: string;
      ack?: { role: string; data: AiModel["data"] | null; provider: string; model: string };
      values?: { provider: string; model: string };
      add?: { fields: Record<string, string>; values: { name: string; baseUrl: string; noStore: boolean } };
    } | null,
  );

  const err = $derived(form?.add?.fields ?? {});

  const providerName = (id: string | null): string =>
    id === null ? messages.aiBuiltIn : (data.providers.find((p) => p.id === id)?.name ?? id);

  function prices(m: (typeof data.models)[number]): string {
    const p = (v: number | null) => (v === null ? messages.aiPriceUnknown : formatMoney(v, data.currency));
    return messages.aiModelPrices(p(m.prices.input), p(m.prices.output));
  }

  /**
   * The values a role's form starts with: what was just sent if it was refused, else the binding, else
   * the suggestion when a provider that can serve it is set up.
   */
  function chosen(role: string): { provider: string; model: string } {
    if ((form?.bindRole === role || form?.ack?.role === role) && form.values) return form.values;
    const b = data.bindings[role as keyof typeof data.bindings];
    if (b) return { provider: b.providerId ?? "builtin", model: b.modelId };
    const s = data.suggested[role as keyof typeof data.suggested];
    return s?.providerId ? { provider: s.providerId, model: s.modelId } : { provider: "", model: "" };
  }

  function option(m: (typeof data.models)[number], role: string): string {
    if (m.builtIn) return m.model;
    const text = messages.aiModelOption(m.model, prices(m));
    return data.suggested[role as keyof typeof data.suggested]?.modelId === m.id
      ? messages.aiModelSuggested(text)
      : text;
  }
</script>

<svelte:head><title>{messages.adminAi}</title></svelte:head>

<div class="narrow">
  <h1>{messages.adminAi}</h1>
  <p>{messages.aiIntro}</p>

  {#if form?.message}<Alert>{form.message}</Alert>{/if}
  {#if form?.notice}<Alert tone="info">{form.notice}</Alert>{/if}
  {#if form?.test}
    {@const t = form.test}
    {#if t.ok}
      <Alert tone="info">
        {messages.aiTestOk(messages.aiRole[t.role] ?? t.role, t.model ?? "", t.latencyMs)}
        {#if t.cost !== null && t.cost > 0}{messages.aiTestCost(formatMoney(t.cost, data.currency))}{/if}
        {#if t.structuredOk}{messages.aiTestStructured}{/if}
      </Alert>
    {:else}
      <Alert>
        {messages.aiTestFailed(
          messages.aiRole[t.role] ?? t.role,
          (t.error && messages.aiErrors[t.error.code]) ?? messages.aiErrors["Unavailable"]!,
        )}
      </Alert>
    {/if}
  {/if}

  {#if data.warnings.length > 0}
    <section class="warnings" aria-labelledby="warnings">
      <h2 id="warnings">{messages.aiWarnings}</h2>
      <ul>
        {#each data.warnings as w (w)}<li>{w}</li>{/each}
      </ul>
    </section>
  {/if}

  <h2>{messages.aiProvidersHeading}</h2>
  {#if data.providers.length === 0}<p>{messages.aiNoProviders}</p>{/if}
  {#each data.providers as p (p.id)}
    <section class="card" aria-labelledby="provider-{p.id}">
      <h3 id="provider-{p.id}" translate="no">{p.name}</h3>
      <p>{messages.aiProviderAddress(p.baseUrl)}</p>
      {#if !p.enabled}<p>{messages.aiProviderOff}</p>{/if}
      {#if p.noStore}<p>{messages.aiProviderNoStore}</p>{/if}
      <p>
        {#if p.secret.needsReentry}{messages.aiKeyReentry}
        {:else if p.secret.set && p.secret.setAt}{messages.aiKeySet(formatDate(p.secret.setAt))}
        {:else}{messages.aiKeyNone}{/if}
      </p>
      <form method="POST" action="?/saveKey" class="key">
        <input type="hidden" name="id" value={p.id} />
        <input type="hidden" name="name" value={p.name} />
        <label for="key-{p.id}">
          {messages.aiKeyNew}<span class="visually-hidden"> ({p.name})</span>
        </label>
        <p class="hint" id="key-{p.id}-hint">{messages.aiKeyHint}</p>
        <input
          id="key-{p.id}"
          name="key"
          type="password"
          autocomplete="off"
          spellcheck="false"
          required
          aria-describedby="key-{p.id}-hint"
        />
        <Button>
          {p.secret.set ? messages.aiKeyReplace : messages.aiKeySave}<span class="visually-hidden"> ({p.name})</span>
        </Button>
      </form>
      <div class="row">
        {#if p.secret.set}
          <form method="POST" action="?/removeKey">
            <input type="hidden" name="id" value={p.id} />
            <input type="hidden" name="name" value={p.name} />
            <Button variant="quiet">
              {messages.aiKeyRemove}<span class="visually-hidden"> ({p.name})</span>
            </Button>
          </form>
        {/if}
        <form method="POST" action="?/toggle">
          <input type="hidden" name="id" value={p.id} />
          <input type="hidden" name="enabled" value={p.enabled ? "false" : "true"} />
          <Button variant="quiet">
            {p.enabled ? messages.aiProviderTurnOff : messages.aiProviderTurnOn}<span class="visually-hidden">
              ({p.name})
            </span>
          </Button>
        </form>
      </div>
    </section>
  {/each}

  <section aria-labelledby="add-provider">
    <h3 id="add-provider">{messages.aiAddHeading}</h3>
    <p>{messages.aiAddIntro}</p>
    <form method="POST" action="?/addProvider">
      <div class="field">
        <label for="add-name">{messages.aiAddName}</label>
        <p class="hint" id="add-name-hint">{messages.aiAddNameHint}</p>
        {#if err["name"]}<p class="error" id="add-name-error">{err["name"]}</p>{/if}
        <input
          id="add-name"
          name="name"
          required
          maxlength="100"
          defaultValue={form?.add?.values.name ?? ""}
          aria-invalid={err["name"] ? "true" : undefined}
          aria-describedby={err["name"] ? "add-name-error add-name-hint" : "add-name-hint"}
        />
      </div>
      <div class="field">
        <label for="add-url">{messages.aiAddUrl}</label>
        <p class="hint" id="add-url-hint">{messages.aiAddUrlHint}</p>
        {#if err["baseUrl"]}<p class="error" id="add-url-error">{err["baseUrl"]}</p>{/if}
        <input
          id="add-url"
          name="baseUrl"
          type="url"
          required
          maxlength="500"
          spellcheck="false"
          defaultValue={form?.add?.values.baseUrl ?? ""}
          aria-invalid={err["baseUrl"] ? "true" : undefined}
          aria-describedby={err["baseUrl"] ? "add-url-error add-url-hint" : "add-url-hint"}
        />
      </div>
      <div class="field">
        <label for="add-key">{messages.aiAddKey}</label>
        <p class="hint" id="add-key-hint">{messages.aiAddKeyHint}</p>
        <input
          id="add-key"
          name="apiKey"
          type="password"
          autocomplete="off"
          spellcheck="false"
          aria-describedby="add-key-hint"
        />
      </div>
      <label class="check">
        <input type="checkbox" name="noStore" defaultChecked={form?.add?.values.noStore ?? false} />
        {messages.aiAddNoStore}
      </label>
      <Button>{messages.aiAddSubmit}</Button>
    </form>
  </section>

  <h2>{messages.aiRolesHeading}</h2>
  <p>{messages.aiRolesIntro}</p>
  <p>{messages.aiTestHint}</p>
  {#each data.roles as role (role)}
    {@const b = data.bindings[role]}
    {@const models = data.models.filter((m) => m.roles.includes(role))}
    {@const start = chosen(role)}
    {@const label = messages.aiRole[role] ?? role}
    <section class="card" aria-labelledby="role-{role}">
      <h3 id="role-{role}">{label}</h3>
      <p>{messages.aiRoleHelp[role]}</p>
      {#if role === "extract"}
        <h4 id="sent-heading">{messages.aiSentHeading}</h4>
        <p>{messages.aiSentIntro}</p>
        <ul aria-labelledby="sent-heading">
          <li>
            {messages.aiSentCheck}
            {data.aiCheck ? messages.aiSentCheckOn : messages.aiSentCheckOff}
            <a href="/admin/library">{messages.aiSentCheckLink}</a>.
          </li>
          <li>{messages.aiSentPrepare}</li>
        </ul>
      {/if}
      {#if b}
        <p>
          {messages.aiBoundTo(
            data.models.find((m) => m.id === b.modelId)?.model ?? b.modelId,
            providerName(b.providerId),
          )}
        </p>
        {#if b.fallbacks.length > 0}
          <p>{messages.aiFallbacks}</p>
          <ul class="chain">
            {#each b.fallbacks as fb (`${fb.providerId}-${fb.modelId}`)}
              <li translate="no">
                {messages.aiFallbackItem(
                  data.models.find((m) => m.id === fb.modelId)?.model ?? fb.modelId,
                  providerName(fb.providerId),
                )}
              </li>
            {/each}
          </ul>
        {/if}
        {#if !data.available[role]?.ok}<Alert>{messages.aiUnavailable}</Alert>{/if}
      {:else}
        {@const suggestion = data.models.find((m) => m.id === data.suggested[role]?.modelId)}
        <p>{messages.aiNotBound}</p>
        {#if suggestion}<p>{messages.aiSuggested(suggestion.model)}</p>{/if}
      {/if}

      <form method="POST" action="?/bind">
        <input type="hidden" name="role" value={role} />
        <div class="field">
          <label for="provider-{role}">{messages.aiBindProvider}</label>
          <select id="provider-{role}" name="provider" required>
            {#if role === "embed"}
              <option value="builtin" selected={start.provider === "builtin"}>{messages.aiBuiltInOption}</option>
            {/if}
            {#each data.providers as p (p.id)}
              <option value={p.id} selected={start.provider === p.id} translate="no">{p.name}</option>
            {/each}
          </select>
        </div>
        <div class="field">
          <label for="model-{role}">{messages.aiBindModel}</label>
          <select id="model-{role}" name="model" required>
            {#each models as m (m.id)}
              <option value={m.id} selected={start.model === m.id} translate="no">
                {option(m, role)}
              </option>
            {/each}
          </select>
        </div>
        {#if form?.ack?.role === role}
          <section class="ack" aria-labelledby="ack-{role}">
            <h4 id="ack-{role}">{messages.aiDataAckTitle}</h4>
            <input type="hidden" name="ackProvider" value={form.ack.provider} />
            <input type="hidden" name="ackModel" value={form.ack.model} />
            {#if form.ack.data}
              <p>{messages.aiTrains[form.ack.data.trainsOnInputs] ?? messages.aiTrains["unknown"]}</p>
              {#if form.ack.data.retention}<p>{messages.aiRetention(form.ack.data.retention)}</p>{/if}
              {#if form.ack.data.checkedAt}<p>{messages.aiCheckedOn(formatDate(form.ack.data.checkedAt))}</p>{/if}
              {#if form.ack.data.notes}<p>{messages.aiDataNotes(form.ack.data.notes)}</p>{/if}
            {/if}
            {#if (b?.fallbacks.length ?? 0) > 0}<p>{messages.aiAckCovers}</p>{/if}
            <label class="check">
              <input type="checkbox" name="ack" required />
              {messages.aiDataAckLabel}
            </label>
          </section>
        {/if}
        <Button>{messages.aiBindSave}<span class="visually-hidden"> ({label})</span></Button>
      </form>
      {#if b}
        <div class="row">
          <form method="POST" action="?/test">
            <input type="hidden" name="role" value={role} />
            <Button variant="quiet">{messages.aiTest}<span class="visually-hidden"> ({label})</span></Button>
          </form>
          <form method="POST" action="?/unbind">
            <input type="hidden" name="role" value={role} />
            <Button variant="quiet">{messages.aiBindRemove}<span class="visually-hidden"> ({label})</span></Button>
          </form>
        </div>
      {/if}
    </section>
  {/each}
</div>

<style>
  h2 {
    font-size: 1.25rem;
    margin-block: 2rem 0.5rem;
  }
  h3 {
    font-size: 1.1rem;
    margin-block: 0 0.5rem;
  }
  h4 {
    font-size: 1rem;
    margin-block: 0 0.5rem;
  }
  .card {
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    padding: 1rem;
    margin-block-end: 1rem;
  }
  .card p {
    margin-block: 0 0.5rem;
  }
  .warnings {
    border-inline-start: 0.25rem solid var(--danger);
    padding-inline-start: 1rem;
  }
  .field,
  .key {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  label {
    font-weight: 600;
  }
  .hint {
    margin: 0;
    color: var(--muted);
    font-size: 0.9rem;
  }
  .error {
    margin: 0;
    color: var(--danger);
    font-weight: 600;
  }
  input:not([type="checkbox"]),
  select {
    font: inherit;
    min-block-size: 2.75rem;
    padding-inline: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--surface);
    color: var(--text);
    max-inline-size: 100%;
  }
  .chain {
    margin-block: 0 0.5rem;
    padding-inline-start: 1.25rem;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin-block-start: 0.75rem;
  }
  .check {
    display: flex;
    gap: 0.5rem;
    align-items: flex-start;
    font-weight: normal;
  }
  input[type="checkbox"] {
    inline-size: 1.25rem;
    block-size: 1.25rem;
    flex: none;
  }
  .ack {
    border: 2px solid var(--accent);
    border-radius: 0.375rem;
    padding: 0.75rem;
    background: var(--accent-surface);
  }
</style>
