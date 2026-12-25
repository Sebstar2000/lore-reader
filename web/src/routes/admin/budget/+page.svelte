<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The instance AI budget (WEB-46, instance part): the monthly hard stop, this month by job, and refusals. -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import { formatDate, formatMoney } from "#lib/format.ts";
  import { messages, num } from "#lib/messages.ts";

  let { data, form: result } = $props();
  const form = $derived(
    result as {
      message?: string;
      saved?: boolean;
      values?: { limit: string; currency: string; enabled: boolean };
    } | null,
  );
  const b = $derived(data.budget);
  const money = (n: number) => formatMoney(n, b.currency);
  const used = $derived(b.limit > 0 ? Math.min(b.spent / b.limit, 1) : b.spent > 0 ? 1 : 0);
</script>

<svelte:head><title>{messages.adminBudget}</title></svelte:head>

<div class="narrow">
  <h1>{messages.adminBudget}</h1>
  <p>{messages.budgetIntro}</p>

  {#if form?.message}<Alert>{form.message}</Alert>{/if}
  {#if form?.saved}<Alert tone="info">{messages.budgetSaved}</Alert>{/if}

  {#if b.enabled}
    <p>{messages.budgetSpent(money(b.spent), money(b.limit))}</p>
    <meter aria-label={messages.budgetMeter} min="0" max="1" low={0.75} high={0.9} optimum={0} value={used}></meter>
  {:else}
    <Alert>{messages.budgetOff}</Alert>
    <p>{messages.budgetSpent(money(b.spent), money(b.limit))}</p>
  {/if}
  {#if b.reserved > 0}<p>{messages.budgetReserved(money(b.reserved))}</p>{/if}
  <p>{messages.budgetResets(formatDate(b.resetsAt))}</p>

  <form method="POST" action="?/save">
    <div class="field">
      <label for="budget-limit">{messages.budgetLimit}</label>
      <p class="hint" id="budget-limit-hint">{messages.budgetLimitHint}</p>
      <input
        id="budget-limit"
        name="limit"
        type="number"
        min="0"
        max="1000000"
        step="0.01"
        inputmode="decimal"
        required
        defaultValue={form?.values?.limit ?? String(b.limit)}
        aria-describedby="budget-limit-hint"
      />
    </div>
    <div class="field">
      <label for="budget-currency">{messages.budgetCurrency}</label>
      <p class="hint" id="budget-currency-hint">{messages.budgetCurrencyHint}</p>
      <input
        id="budget-currency"
        name="currency"
        required
        maxlength="3"
        pattern={"[A-Za-z]{3}"}
        autocapitalize="characters"
        spellcheck="false"
        defaultValue={form?.values?.currency ?? b.currency}
        aria-describedby="budget-currency-hint"
      />
    </div>
    <label class="check">
      <input type="checkbox" name="enabled" defaultChecked={form?.values?.enabled ?? b.enabled} />
      {messages.budgetEnabled}
    </label>
    <Button>{messages.budgetSave}</Button>
  </form>

  <h2>{messages.budgetByRole}</h2>
  {#if data.byRole === null}
    <Alert>{messages.budgetHistoryUnavailable}</Alert>
  {:else if data.byRole.length === 0}
    <p>{messages.budgetNothing}</p>
  {:else}
    <table>
      <thead>
        <tr>
          <th scope="col">{messages.budgetJobCol}</th>
          <th scope="col" class="n">{messages.budgetCallsCol}</th>
          <th scope="col" class="n">{messages.budgetCostCol}</th>
        </tr>
      </thead>
      <tbody>
        {#each data.byRole as r (r.key)}
          <tr>
            <th scope="row">{(r.key && messages.aiRole[r.key]) || messages.budgetOtherRole}</th>
            <td class="n">{num(r.calls)}</td>
            <td class="n">{money(r.cost)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}

  <h2>{messages.budgetRefusals}</h2>
  {#if data.refusals === null}
    <Alert>{messages.budgetRefusalsUnavailable}</Alert>
  {:else if data.refusals.length === 0}
    <p>{messages.budgetRefusalsNone}</p>
  {:else}
    <ul>
      {#each data.refusals as c (c.id)}
        <li>
          {messages.budgetRefusal(
            formatDate(c.at),
            messages.aiRole[c.role] ?? c.role,
            messages.budgetOutcome[c.outcome] ?? c.outcome,
          )}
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
  meter {
    inline-size: 100%;
    block-size: 1.25rem;
  }
  .field {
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
  input:not([type="checkbox"]) {
    font: inherit;
    min-block-size: 2.75rem;
    padding-inline: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--surface);
    color: var(--text);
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
  table {
    border-collapse: collapse;
    inline-size: 100%;
  }
  th,
  td {
    text-align: start;
    padding: 0.5rem;
    border-block-end: 1px solid var(--border);
  }
  .n {
    text-align: end;
    font-variant-numeric: tabular-nums;
  }
</style>
