<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A labelled text input with an optional hint and error, linked for assistive technology (WEB-52). -->
<script lang="ts">
  import type { HTMLInputAttributes } from "svelte/elements";

  interface Props extends Omit<HTMLInputAttributes, "value"> {
    name: string;
    label: string;
    value?: string;
    hint?: string | undefined;
    error?: string | undefined;
  }
  let { name, label, value = $bindable(""), hint, error, type = "text", ...rest }: Props = $props();
  const id = $derived(`field-${name}`);
  const describedBy = $derived(
    [error ? `${id}-error` : "", hint ? `${id}-hint` : ""].filter(Boolean).join(" ") || undefined,
  );
</script>

<div class="field">
  <label for={id}>{label}</label>
  {#if hint}<p class="hint" id="{id}-hint">{hint}</p>{/if}
  {#if error}<p class="error" id="{id}-error">{error}</p>{/if}
  <input
    {id}
    {name}
    {type}
    bind:value
    aria-invalid={error ? "true" : undefined}
    aria-describedby={describedBy}
    {...rest}
  />
</div>

<style>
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
  .error {
    margin: 0;
    color: var(--danger);
    font-weight: 600;
  }
  input {
    font: inherit;
    min-block-size: 2.75rem;
    padding-inline: 0.75rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--surface);
    color: var(--text);
  }
  input[aria-invalid="true"] {
    border-color: var(--danger);
  }
</style>
