<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The admin pages built so far. The full admin area arrives with M28 (WEB-43 to WEB-47); the AI pages came early (M28a). -->
<script lang="ts">
  import { messages } from "#lib/messages.ts";
</script>

<svelte:head><title>{messages.adminTitle}</title></svelte:head>

<h1>{messages.adminTitle}</h1>
<ul class="links">
  <li><a href="/admin/invites">{messages.adminInvites}</a></li>
  <li><a href="/admin/users">{messages.adminUsers}</a></li>
  <li><a href="/admin/storage">{messages.adminStorage}</a></li>
  <li><a href="/admin/library">{messages.adminLibrary}</a></li>
  <li><a href="/admin/activity">{messages.adminActivity}</a></li>
  <li><a href="/admin/importers">{messages.adminImporters}</a></li>
  <li><a href="/admin/policy">{messages.adminPolicy}</a></li>
  <li><a href="/admin/ai">{messages.adminAi}</a></li>
  <li><a href="/admin/budget">{messages.adminBudget}</a></li>
  <li><a href="/admin/jobs">{messages.adminJobs}</a></li>
  <li><a href="/admin/knowledge">{messages.adminKnowledge}</a></li>
</ul>

<style>
  .links {
    padding-inline-start: 1.25rem;
  }
  .links a {
    min-block-size: 2.75rem;
    display: inline-flex;
    align-items: center;
  }
</style>
