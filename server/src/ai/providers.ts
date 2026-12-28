// SPDX-License-Identifier: AGPL-3.0-only
// Providers and role bindings (ai-providers §7, D09). An admin binds each role to a provider and a
// catalogue model; every other area asks the layer for a role, never for a vendor. A provider's key lives
// in the secret store under `provider:<id>` (AI-29); this module only ever reports whether it is set.
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.ts";
import { uuid7, type Clock, type Ids } from "../determinism.ts";
import type { SecretStore } from "../secrets/store.ts";
import { bundledEmbedModelId, type Catalogue, type ModelEntry } from "./catalogue.ts";
import type { ChatSettings, Role } from "./types.ts";

/**
 * Whether a provider's address is this machine: `localhost` or a loopback IP literal. Anything else, a
 * private network address included, may forward what it is sent elsewhere, so it counts as remote for the
 * notices that say where text goes (D27) and for the plain-HTTP warning.
 */
export function isLoopback(baseUrl: string): boolean {
  let h: string;
  try {
    h = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (h === "localhost") return true;
  if (h === "[::1]") return true;
  return isIPv4(h) && h.startsWith("127.");
}

function isIPv4(h: string): boolean {
  const parts = h.split(".");
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

export interface Provider {
  id: string;
  name: string;
  adapter: "openai-compatible";
  baseUrl: string;
  noStore: boolean;
  dataAck: { by: string | null; at: string } | null;
  enabled: boolean;
}

export interface ProviderView extends Provider {
  secret: { set: boolean; needsReentry: boolean; setAt: string | null };
}

export interface BindingSettings extends ChatSettings {
  /** Requests in flight at once for this binding (AI-8); the rest wait in a queue. */
  maxConcurrent?: number;
}

export interface Target {
  providerId: string | null;
  modelId: string;
}

export interface Binding {
  role: Role;
  providerId: string | null;
  modelId: string;
  settings: BindingSettings;
  /** Tried in order, only after availability errors (AI-31). Never for `embed` (AI-32). */
  fallbacks: Target[];
  enabled: boolean;
  updatedBy: string | null;
  updatedAt: string;
}

/** A target resolved for a call: the provider (null for in-process) and its catalogue entry. */
export interface Resolved {
  provider: Provider | null;
  model: ModelEntry;
  settings: BindingSettings;
}

export const secretPurpose = (providerId: string): string => `provider:${providerId}`;

interface ProviderRow {
  id: string;
  name: string;
  adapter: "openai-compatible";
  base_url: string;
  no_store: number;
  data_ack_by: string | null;
  data_ack_at: string | null;
  enabled: number;
}

interface BindingRow {
  role: Role;
  provider_id: string | null;
  model_id: string;
  settings: string;
  fallbacks: string;
  enabled: number;
  updated_by: string | null;
  updated_at: string;
}

const originOf = (url: string): string | null => (URL.canParse(url) ? new URL(url).origin : null);

const providerOf = (r: ProviderRow): Provider => ({
  id: r.id,
  name: r.name,
  adapter: r.adapter,
  baseUrl: r.base_url,
  noStore: r.no_store === 1,
  dataAck: r.data_ack_at ? { by: r.data_ack_by, at: r.data_ack_at } : null,
  enabled: r.enabled === 1,
});

const bindingOf = (r: BindingRow): Binding => ({
  role: r.role,
  providerId: r.provider_id,
  modelId: r.model_id,
  settings: JSON.parse(r.settings) as BindingSettings,
  fallbacks: JSON.parse(r.fallbacks) as Target[],
  enabled: r.enabled === 1,
  updatedBy: r.updated_by,
  updatedAt: r.updated_at,
});

export class Providers {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;
  private readonly ids: Ids;
  readonly secrets: SecretStore;
  private readonly catalogue: Catalogue;
  /** Called after any binding change (the passages indexer marks books stale, AI-12). */
  onBindingChange: ((role: Role) => void) | undefined;

  constructor(d: { db: DatabaseSync; clock: Clock; ids: Ids; secrets: SecretStore; catalogue: Catalogue }) {
    this.db = d.db;
    this.clock = d.clock;
    this.ids = d.ids;
    this.secrets = d.secrets;
    this.catalogue = d.catalogue;
  }

  list(): ProviderView[] {
    const rows = this.db.prepare(`SELECT * FROM ai_providers ORDER BY name, id`).all() as unknown as ProviderRow[];
    const secrets = new Map(this.secrets.list().map((s) => [s.purpose, s]));
    return rows.map((r) => {
      const s = secrets.get(secretPurpose(r.id));
      return {
        ...providerOf(r),
        secret: { set: !!s, needsReentry: s?.needsReentry ?? false, setAt: s ? (s.rotatedAt ?? s.createdAt) : null },
      };
    });
  }

  get(id: string): Provider | undefined {
    const r = this.db.prepare(`SELECT * FROM ai_providers WHERE id = ?`).get(id) as ProviderRow | undefined;
    return r ? providerOf(r) : undefined;
  }

  view(id: string): ProviderView | undefined {
    return this.list().find((p) => p.id === id);
  }

  create(p: { name: string; baseUrl: string; noStore?: boolean }): Provider {
    const now = this.clock.now();
    const id = uuid7(this.ids, now);
    this.db
      .prepare(
        `INSERT INTO ai_providers (id, name, adapter, base_url, no_store, created_at, updated_at)
         VALUES (?, ?, 'openai-compatible', ?, ?, ?, ?)`,
      )
      .run(id, p.name, p.baseUrl, p.noStore ? 1 : 0, now.toISOString(), now.toISOString());
    return this.get(id)!;
  }

  update(
    id: string,
    p: { name?: string; baseUrl?: string; noStore?: boolean; enabled?: boolean },
  ): Provider | undefined {
    const cur = this.get(id);
    if (!cur) return undefined;
    transaction(this.db, () => {
      if (p.baseUrl !== undefined && p.baseUrl !== cur.baseUrl) {
        // A new endpoint may send data somewhere else, so the data acknowledgement starts over (AI-36).
        this.db.prepare(`UPDATE ai_providers SET data_ack_by = NULL, data_ack_at = NULL WHERE id = ?`).run(id);
        // A key is for the server it was entered for: another one never receives it (AI-29).
        if (originOf(p.baseUrl) !== originOf(cur.baseUrl)) this.clearSecret(id);
      }
      this.db
        .prepare(
          `UPDATE ai_providers SET name = ?, base_url = ?, no_store = ?, enabled = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          p.name ?? cur.name,
          p.baseUrl ?? cur.baseUrl,
          (p.noStore ?? cur.noStore) ? 1 : 0,
          (p.enabled ?? cur.enabled) ? 1 : 0,
          this.clock.now().toISOString(),
          id,
        );
    });
    return this.get(id);
  }

  /** Record the admin's acknowledgement of the provider's data notes (AI-36). */
  acknowledgeData(id: string, userId: string): void {
    this.db
      .prepare(`UPDATE ai_providers SET data_ack_by = ?, data_ack_at = ? WHERE id = ?`)
      .run(userId, this.clock.now().toISOString(), id);
  }

  setSecret(id: string, value: string): void {
    this.secrets.putSecret(secretPurpose(id), value);
  }

  clearSecret(id: string): void {
    this.secrets.deleteSecret(secretPurpose(id));
  }

  bindings(): Binding[] {
    return (this.db.prepare(`SELECT * FROM ai_bindings ORDER BY role`).all() as unknown as BindingRow[]).map(bindingOf);
  }

  binding(role: Role): Binding | undefined {
    const r = this.db.prepare(`SELECT * FROM ai_bindings WHERE role = ?`).get(role) as BindingRow | undefined;
    return r ? bindingOf(r) : undefined;
  }

  bind(
    b: {
      role: Role;
      providerId: string | null;
      modelId: string;
      settings?: BindingSettings;
      fallbacks?: Target[];
      enabled?: boolean;
    },
    by: string | null,
  ): Binding {
    this.db
      .prepare(
        `INSERT INTO ai_bindings (role, provider_id, model_id, settings, fallbacks, enabled, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (role) DO UPDATE SET provider_id = excluded.provider_id, model_id = excluded.model_id,
           settings = excluded.settings, fallbacks = excluded.fallbacks, enabled = excluded.enabled,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(
        b.role,
        b.providerId,
        b.modelId,
        JSON.stringify(b.settings ?? {}),
        JSON.stringify(b.role === "embed" ? [] : (b.fallbacks ?? [])),
        b.enabled === false ? 0 : 1,
        by,
        this.clock.now().toISOString(),
      );
    this.onBindingChange?.(b.role);
    return this.binding(b.role)!;
  }

  unbind(role: Role): void {
    this.db.prepare(`DELETE FROM ai_bindings WHERE role = ?`).run(role);
    this.onBindingChange?.(role);
  }

  /**
   * The targets to try for a role, primary first. The `embed` role defaults to the bundled model when
   * unbound (ING-40), so search works with nothing configured. Empty when the role is not configured.
   */
  targets(role: Role): Resolved[] | { notConfigured: string } {
    const b = this.binding(role);
    if (!b) {
      if (role === "embed") {
        const model = this.catalogue.get(bundledEmbedModelId);
        if (model) return [{ provider: null, model, settings: {} }];
      }
      return { notConfigured: `no ${role} model is configured` };
    }
    if (!b.enabled) return { notConfigured: `the ${role} binding is disabled` };
    // A fallback is only used when the primary fails at call time (AI-14). An unusable primary is a
    // configuration problem, so it is reported rather than silently replaced by the first fallback.
    const resolve = (t: Target): Resolved | undefined => {
      const model = this.catalogue.get(t.modelId);
      const provider = t.providerId ? (this.get(t.providerId) ?? null) : null;
      if (!model || (t.providerId && !provider)) return undefined;
      if (provider && !provider.enabled) return undefined;
      return { provider, model, settings: b.settings };
    };
    const primary = resolve({ providerId: b.providerId, modelId: b.modelId });
    if (!primary) return { notConfigured: `the ${role} binding names no usable provider and model` };
    const out: Resolved[] = [primary];
    for (const t of b.fallbacks) {
      const r = resolve(t);
      if (r) out.push(r);
    }
    return out;
  }
}
