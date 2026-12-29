// SPDX-License-Identifier: AGPL-3.0-only
// Provider admin operations (ai-providers §6, served for server-and-admin) and a book's capability
// (ingestion §6.4). Admin only, except capability, which any reader with access to the book may read.
// The admin pages arrive at M28; until then these routes are the admin's interface.
//
// Secrets go in and never come out: responses say only whether a key is set and when (AI-29).
import type { Accounts } from "../accounts/service.ts";
import type { Ai } from "../ai/service.ts";
import { needsDataAck } from "../ai/catalogue.ts";
import type { ModelEntry } from "../ai/catalogue.ts";
import { groupings, type Grouping, type RecordFilter } from "../ai/records.ts";
import { roles, type Role } from "../ai/types.ts";
import { isLoopback, type Binding, type BindingSettings, type Target } from "../ai/providers.ts";
import { isOpenRouter } from "../ai/adapters/openai-compatible.ts";
import { ProblemError, problems, type FieldError } from "../http/problem.ts";
import type { RequestContext, RouteDef } from "../http/router.ts";
import type { PassageIndex } from "../search/indexer.ts";
import { me } from "./accounts.ts";

async function object(ctx: RequestContext): Promise<Record<string, unknown>> {
  const body = await ctx.body();
  if (body === undefined) return {};
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw problems.validation([], "The body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}

function invalid(path: string, code = "invalid"): ProblemError {
  return problems.validation([{ path, code }]);
}

function str(
  b: Record<string, unknown>,
  k: string,
  opts: { max?: number; optional?: boolean } = {},
): string | undefined {
  const v = b[k];
  if (v === undefined && opts.optional) return undefined;
  if (typeof v !== "string" || v.trim() === "" || v.length > (opts.max ?? 200)) throw invalid(k);
  return v.trim();
}

function bool(b: Record<string, unknown>, k: string): boolean | undefined {
  const v = b[k];
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") throw invalid(k);
  return v;
}

/** An http(s) base URL without credentials, query or fragment. */
function baseUrl(v: string, path: string): string {
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw invalid(path);
  }
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password || u.search || u.hash) throw invalid(path);
  return u.toString().replace(/\/+$/, "");
}

function role(v: string | undefined): Role {
  if (!v || !(roles as readonly string[]).includes(v)) throw problems.notFound();
  return v as Role;
}

function settingsOf(v: unknown): BindingSettings {
  if (v === undefined) return {};
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw invalid("settings");
  const s = v as Record<string, unknown>;
  const out: BindingSettings = {};
  const fields: FieldError[] = [];
  const num = (k: keyof BindingSettings, min: number, max: number, int: boolean): void => {
    const x = s[k];
    if (x === undefined) return;
    if (typeof x !== "number" || x < min || x > max || (int && !Number.isInteger(x)))
      fields.push({ path: `settings.${k}`, code: "invalid" });
    else (out as Record<string, number>)[k] = x;
  };
  num("temperature", 0, 2, false);
  num("maxOutputTokens", 1, 1_000_000, true);
  // Kept under the budget reservation lifetime (one hour), so a hold never lapses mid-call.
  num("timeoutMs", 1000, 1_800_000, true);
  num("maxConcurrent", 1, 64, true);
  if (s["reasoningEffort"] !== undefined) {
    if (typeof s["reasoningEffort"] !== "string" || s["reasoningEffort"].length > 20)
      fields.push({ path: "settings.reasoningEffort", code: "invalid" });
    else out.reasoningEffort = s["reasoningEffort"];
  }
  for (const k of Object.keys(s)) {
    if (!["temperature", "maxOutputTokens", "timeoutMs", "maxConcurrent", "reasoningEffort"].includes(k))
      fields.push({ path: `settings.${k}`, code: "unknown" });
  }
  if (fields.length) throw problems.validation(fields);
  return out;
}

const modelRoles = new Set<string>(roles);

/** Validate an admin's catalogue entry (AI-13). Prices may be null (unknown), never missing. */
function modelEntryOf(id: string, b: Record<string, unknown>): Omit<ModelEntry, "source" | "asOf"> {
  const fields: FieldError[] = [];
  const bad = (path: string): void => {
    fields.push({ path, code: "invalid" });
  };
  const adapter = b["adapter"];
  if (adapter !== "openai-compatible") bad("adapter");
  const model = b["model"];
  if (typeof model !== "string" || !model.trim() || model.length > 200) bad("model");
  const rs = b["roles"];
  if (!Array.isArray(rs) || rs.length === 0 || !rs.every((r) => typeof r === "string" && modelRoles.has(r)))
    bad("roles");
  const int = (k: string, min: number): number => {
    const v = b[k];
    if (typeof v !== "number" || !Number.isInteger(v) || v < min) {
      bad(k);
      return 0;
    }
    return v;
  };
  const contextWindow = int("contextWindow", 1);
  const maxOutput = int("maxOutput", 0);
  const so = b["structuredOutput"] ?? "prompt";
  if (!["json-schema", "json-mode", "prompt"].includes(so as string)) bad("structuredOutput");
  const pc = b["promptCaching"] ?? "automatic";
  if (!["automatic", "explicit", "none"].includes(pc as string)) bad("promptCaching");
  const prices = b["prices"] as Record<string, unknown> | undefined;
  const price = (k: string, required: boolean): number | null | undefined => {
    const v = prices?.[k];
    if (v === undefined && !required) return undefined;
    if (v === null) return null;
    if (typeof v !== "number" || v < 0 || !Number.isFinite(v)) {
      bad(`prices.${k}`);
      return null;
    }
    return v;
  };
  if (typeof prices !== "object" || prices === null) bad("prices");
  const data = (b["data"] ?? {}) as Record<string, unknown>;
  const trains = data["trainsOnInputs"] ?? "unknown";
  if (!["no", "opt-out", "yes", "unknown"].includes(trains as string)) bad("data.trainsOnInputs");
  const family = b["family"];
  if (family !== undefined && family !== null && (typeof family !== "string" || family.length > 60)) bad("family");
  const weights = b["weightsLicence"];
  if (weights !== undefined && weights !== null && (typeof weights !== "string" || weights.length > 60))
    bad("weightsLicence");
  const minors = b["allowsMinors"];
  if (minors !== undefined && minors !== null && typeof minors !== "boolean") bad("allowsMinors");
  const embedding = b["embedding"] as Record<string, unknown> | undefined;
  // An embedding model must say its dimensions: they define the space its vectors live in (AI-11).
  const embeds = Array.isArray(rs) && rs.includes("embed");
  if (
    (embeds && embedding === undefined) ||
    (embedding !== undefined &&
      (typeof embedding !== "object" ||
        embedding === null ||
        typeof embedding["dimensions"] !== "number" ||
        !Number.isInteger(embedding["dimensions"]) ||
        embedding["dimensions"] < 1))
  )
    bad("embedding");
  const effort = b["defaultEffort"];
  if (effort !== undefined && (typeof effort !== "string" || !effort || effort.length > 20)) bad("defaultEffort");
  if (fields.length) throw problems.validation(fields);
  const p = {
    input: price("input", true)!,
    output: price("output", true)!,
    ...(price("cachedInput", false) !== undefined ? { cachedInput: price("cachedInput", false)! } : {}),
    ...(price("cacheWrite", false) !== undefined ? { cacheWrite: price("cacheWrite", false)! } : {}),
  };
  return {
    id,
    adapter: "openai-compatible",
    model: (model as string).trim(),
    family: (family as string | null | undefined) ?? null,
    roles: rs as Role[],
    contextWindow,
    maxOutput,
    structuredOutput: so as ModelEntry["structuredOutput"],
    promptCaching: pc as ModelEntry["promptCaching"],
    streaming: b["streaming"] !== false,
    reasoning: Array.isArray(b["reasoning"])
      ? (b["reasoning"] as unknown[]).filter((x): x is string => typeof x === "string")
      : null,
    ...(effort !== undefined ? { defaultEffort: effort as string } : {}),
    tokenizer: "estimate",
    prices: p,
    data: {
      trainsOnInputs: trains as ModelEntry["data"]["trainsOnInputs"],
      retention: typeof data["retention"] === "string" ? data["retention"] : null,
      checkedAt: typeof data["checkedAt"] === "string" ? data["checkedAt"] : null,
      ...(typeof data["notes"] === "string" ? { notes: data["notes"] } : {}),
    },
    allowsMinors: (minors as boolean | null | undefined) ?? null,
    weightsLicence: (weights as string | null | undefined) ?? null,
    evalStatus: [],
    ...(embedding
      ? {
          embedding: {
            dimensions: embedding["dimensions"] as number,
            normalisation: "l2" as const,
            revision: typeof embedding["revision"] === "string" ? embedding["revision"] : "unversioned",
            maxInputTokens: typeof embedding["maxInputTokens"] === "number" ? embedding["maxInputTokens"] : 512,
          },
        }
      : {}),
  };
}

function dataAckRequired(model: ModelEntry): ProblemError {
  const p = new ProblemError(
    409,
    "ai.data-ack-required",
    "Acknowledge the provider's data notes",
    `The catalogue says this provider's use of inputs for training is "${model.data.trainsOnInputs}". Send acknowledgeDataPolicy: true to bind it.`,
  );
  p.extensions = { data: model.data };
  return p;
}

/** The judge should come from another model family than chat (AI-40). */
function warnings(ai: Ai): string[] {
  const out: string[] = [];
  const fam = (r: Role): string | null => {
    const b = ai.providers.binding(r);
    return b ? (ai.catalogue.get(b.modelId)?.family ?? null) : null;
  };
  const chat = fam("chat");
  const judge = fam("judge");
  if (chat && judge && chat === judge)
    out.push(`the judge model is from the same family as chat (${chat}); judged evals may flatter it`);
  if (!ai.bundled.available())
    out.push("the bundled embedding model is not installed, so books cannot become searchable");
  // A key (and book text) sent over plain HTTP is readable on the network, unless it stays on this machine.
  for (const p of ai.providers.list()) {
    if (p.secret.set && plainRemote(p.baseUrl))
      out.push(`provider ${p.name} sends its key over plain HTTP to another machine; use https`);
  }
  return out;
}

/**
 * What the admin page offers for each unbound role: the suggested model, and the OpenRouter provider to
 * reach it through when one is set up (the suggested models are listed under OpenRouter's names).
 */
function suggestions(ai: Ai): Partial<Record<Role, { providerId: string | null; modelId: string }>> {
  const provider = ai.providers.list().find((p) => p.enabled && isOpenRouter(p.baseUrl));
  return Object.fromEntries(
    roles.flatMap((r) => {
      const m = ai.catalogue.suggested(r);
      return m ? [[r, { providerId: provider?.id ?? null, modelId: m.id }]] : [];
    }),
  );
}

function plainRemote(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).protocol === "http:" && !isLoopback(baseUrl);
  } catch {
    return false;
  }
}

function filterOf(q: URLSearchParams): RecordFilter {
  const f: RecordFilter = {};
  for (const [k, field] of [
    ["from", "from"],
    ["to", "to"],
    ["role", "role"],
    ["model", "model"],
    ["purpose", "purpose"],
    ["userId", "payerUserId"],
  ] as const) {
    const v = q.get(k);
    if (v === null) continue;
    if ((k === "from" || k === "to") && Number.isNaN(Date.parse(v))) throw invalid(k);
    f[field] = k === "from" || k === "to" ? new Date(v).toISOString() : v;
  }
  const outcome = q.get("outcome");
  if (outcome !== null) {
    const list = outcome.split(",");
    if (list.length > 20 || !list.every((o) => /^[A-Za-z]{1,40}$/.test(o))) throw invalid("outcome");
    f.outcomes = list;
  }
  return f;
}

export function aiRoutes(d: {
  ai: Ai;
  passages: PassageIndex;
  accounts: Accounts;
  capability: (bookId: string) => unknown;
}): RouteDef[] {
  const { ai, passages } = d;
  // Every change to where book text and money go is in the audit log (SRV-11), never with the key itself.
  const audit = (ctx: RequestContext, action: string, target: string[], before?: unknown, after?: unknown): void =>
    d.accounts.audit(me(ctx).userId, action, target, before, after);
  const providerFacts = (id: string): unknown => {
    const p = ai.providers.get(id);
    return p && { name: p.name, baseUrl: p.baseUrl, noStore: p.noStore, enabled: p.enabled };
  };
  const providerOr404 = (ctx: RequestContext): string => {
    const id = ctx.params["providerId"]!;
    if (!ai.providers.get(id)) throw problems.notFound();
    return id;
  };
  const bindingView = (b: Binding): unknown => b;

  return [
    {
      method: "GET",
      path: "/api/v1/books/{bookId}/capability",
      access: "user",
      operationId: "getBookCapability",
      handler: (ctx) => ({ status: 200, json: d.capability(ctx.params["bookId"]!) }),
    },
    {
      method: "GET",
      path: "/api/v1/admin/ai",
      access: "admin",
      operationId: "getAiSettings",
      handler: () => ({
        status: 200,
        json: {
          providers: ai.providers.list(),
          bindings: ai.providers.bindings().map(bindingView),
          roles: Object.fromEntries(roles.map((r) => [r, ai.layer.available(r)])),
          suggested: suggestions(ai),
          budget: ai.budgets.instance(),
          warnings: warnings(ai),
        },
      }),
    },
    {
      method: "POST",
      path: "/api/v1/admin/ai/providers",
      access: "admin",
      operationId: "createAiProvider",
      handler: async (ctx) => {
        const b = await object(ctx);
        const name = str(b, "name", { max: 100 })!;
        const url = baseUrl(str(b, "baseUrl", { max: 500 })!, "baseUrl");
        const noStore = bool(b, "noStore");
        const apiKey = str(b, "apiKey", { max: 4096, optional: true });
        const p = ai.providers.create({ name, baseUrl: url, ...(noStore !== undefined ? { noStore } : {}) });
        if (apiKey) ai.providers.setSecret(p.id, apiKey);
        audit(ctx, "ai.provider-create", [p.id], undefined, { ...(providerFacts(p.id) as object), keySet: !!apiKey });
        return { status: 201, json: ai.providers.view(p.id) };
      },
    },
    {
      method: "PATCH",
      path: "/api/v1/admin/ai/providers/{providerId}",
      access: "admin",
      operationId: "updateAiProvider",
      handler: async (ctx) => {
        const id = providerOr404(ctx);
        const b = await object(ctx);
        const name = str(b, "name", { max: 100, optional: true });
        const url = b["baseUrl"] === undefined ? undefined : baseUrl(str(b, "baseUrl", { max: 500 })!, "baseUrl");
        const noStore = bool(b, "noStore");
        const enabled = bool(b, "enabled");
        const ack = bool(b, "acknowledgeDataPolicy");
        const before = providerFacts(id);
        ai.providers.update(id, {
          ...(name !== undefined ? { name } : {}),
          ...(url !== undefined ? { baseUrl: url } : {}),
          ...(noStore !== undefined ? { noStore } : {}),
          ...(enabled !== undefined ? { enabled } : {}),
        });
        if (ack) ai.providers.acknowledgeData(id, me(ctx).userId);
        audit(ctx, "ai.provider-update", [id], before, {
          ...(providerFacts(id) as object),
          ...(ack ? { dataAcknowledged: true } : {}),
        });
        return { status: 200, json: ai.providers.view(id) };
      },
    },
    {
      method: "PUT",
      path: "/api/v1/admin/ai/providers/{providerId}/secret",
      access: "admin",
      operationId: "setAiProviderSecret",
      handler: async (ctx) => {
        const id = providerOr404(ctx);
        const value = str(await object(ctx), "value", { max: 4096 })!;
        ai.providers.setSecret(id, value);
        audit(ctx, "ai.key-set", [id]);
        return { status: 204 };
      },
    },
    {
      method: "DELETE",
      path: "/api/v1/admin/ai/providers/{providerId}/secret",
      access: "admin",
      operationId: "clearAiProviderSecret",
      handler: (ctx) => {
        const id = providerOr404(ctx);
        ai.providers.clearSecret(id);
        audit(ctx, "ai.key-clear", [id]);
        return { status: 204 };
      },
    },
    {
      method: "GET",
      path: "/api/v1/admin/ai/models",
      access: "admin",
      operationId: "listAiModels",
      handler: () => ({ status: 200, json: { items: ai.catalogue.list() } }),
    },
    {
      method: "PUT",
      path: "/api/v1/admin/ai/models/{modelId}",
      access: "admin",
      operationId: "putAiModel",
      handler: async (ctx) => {
        const id = ctx.params["modelId"]!;
        if (!/^[A-Za-z0-9:._/@-]{1,200}$/.test(id)) throw invalid("modelId");
        const existing = ai.catalogue.get(id);
        if (existing?.adapter === "in-process") throw problems.forbidden();
        const next = modelEntryOf(id, await object(ctx));
        const clash = ai.catalogue
          .list()
          .find((m) => m.id !== id && m.adapter === next.adapter && m.model === next.model);
        if (clash) throw invalid("model", "duplicate");
        const entry = ai.catalogue.put(next);
        audit(ctx, "ai.model", [id], existing && { prices: existing.prices, data: existing.data }, {
          prices: entry.prices,
          data: entry.data,
        });
        // Changing the bound embedding model's entry (its revision or dimensions) changes the space.
        if (ai.providers.binding("embed")?.modelId === id) ai.providers.onBindingChange?.("embed");
        return { status: existing ? 200 : 201, json: entry };
      },
    },
    {
      method: "PUT",
      path: "/api/v1/admin/ai/bindings/{role}",
      access: "admin",
      operationId: "putAiBinding",
      handler: async (ctx) => {
        const r = role(ctx.params["role"]);
        const b = await object(ctx);
        const target = (v: unknown, path: string): Target => {
          if (typeof v !== "object" || v === null) throw invalid(path);
          const t = v as Record<string, unknown>;
          const providerId = t["providerId"] ?? null;
          const modelId = t["modelId"];
          if (typeof modelId !== "string") throw invalid(`${path}.modelId`);
          const model = ai.catalogue.get(modelId);
          if (!model || !model.roles.includes(r)) throw invalid(`${path}.modelId`, "not-for-role");
          if (model.adapter === "in-process") {
            if (providerId !== null) throw invalid(`${path}.providerId`);
          } else if (typeof providerId !== "string" || !ai.providers.get(providerId)) {
            throw invalid(`${path}.providerId`);
          }
          return { providerId: providerId as string | null, modelId };
        };
        const primary = target(b, "");
        const fb = b["fallbacks"] ?? [];
        if (!Array.isArray(fb) || fb.length > 4) throw invalid("fallbacks");
        if (r === "embed" && fb.length > 0) throw invalid("fallbacks", "not-for-embed");
        const fallbacks = fb.map((x, i) => target(x, `fallbacks[${i}]`));
        // Binding a provider whose data notes need it requires an explicit acknowledgement (AI-36).
        const ack = bool(b, "acknowledgeDataPolicy") === true;
        for (const t of [primary, ...fallbacks]) {
          if (!t.providerId) continue;
          const model = ai.catalogue.get(t.modelId)!;
          const provider = ai.providers.get(t.providerId)!;
          if (needsDataAck(model) && !provider.dataAck) {
            if (!ack) throw dataAckRequired(model);
            ai.providers.acknowledgeData(t.providerId, me(ctx).userId);
          }
        }
        const enabled = bool(b, "enabled");
        const before = ai.providers.binding(r);
        const binding = ai.providers.bind(
          {
            role: r,
            providerId: primary.providerId,
            modelId: primary.modelId,
            settings: settingsOf(b["settings"]),
            fallbacks,
            ...(enabled !== undefined ? { enabled } : {}),
          },
          me(ctx).userId,
        );
        audit(ctx, "ai.binding", [r], before, binding);
        return { status: 200, json: { binding, warnings: warnings(ai) } };
      },
    },
    {
      method: "DELETE",
      path: "/api/v1/admin/ai/bindings/{role}",
      access: "admin",
      operationId: "deleteAiBinding",
      handler: (ctx) => {
        const r = role(ctx.params["role"]);
        const before = ai.providers.binding(r);
        ai.providers.unbind(r);
        audit(ctx, "ai.binding", [r], before, null);
        return { status: 204 };
      },
    },
    {
      method: "POST",
      path: "/api/v1/admin/ai/bindings/{role}/test",
      access: "admin",
      operationId: "testAiBinding",
      handler: async (ctx) => ({ status: 200, json: await ai.layer.test(role(ctx.params["role"]), me(ctx).userId) }),
    },
    {
      method: "GET",
      path: "/api/v1/admin/ai/budget",
      access: "admin",
      operationId: "getAiBudget",
      handler: () => ({ status: 200, json: ai.budgets.instance() }),
    },
    {
      method: "PATCH",
      path: "/api/v1/admin/ai/budget",
      access: "admin",
      operationId: "updateAiBudget",
      handler: async (ctx) => {
        const b = await object(ctx);
        const limit = b["limit"];
        if (limit !== undefined && (typeof limit !== "number" || !(limit >= 0) || limit > 1_000_000))
          throw invalid("limit");
        const currency = b["currency"];
        if (currency !== undefined && (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)))
          throw invalid("currency");
        const enabled = bool(b, "enabled");
        const facts = (): unknown => {
          const { limit, currency, enabled } = ai.budgets.instance();
          return { limit, currency, enabled };
        };
        const before = facts();
        const json = ai.budgets.setInstance({
          ...(limit !== undefined ? { limit: limit as number } : {}),
          ...(currency !== undefined ? { currency: currency as string } : {}),
          ...(enabled !== undefined ? { enabled } : {}),
        });
        audit(ctx, "ai.budget", [], before, facts());
        return { status: 200, json };
      },
    },
    {
      method: "GET",
      path: "/api/v1/admin/ai/calls",
      access: "admin",
      operationId: "listAiCalls",
      handler: (ctx) => {
        const q = ctx.url.searchParams;
        const limit = Number(q.get("limit") ?? 100);
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw invalid("limit");
        const items = ai.records.list(filterOf(q), limit + 1, q.get("cursor") ?? undefined);
        const more = items.length > limit;
        const page = items.slice(0, limit);
        return { status: 200, json: { items: page, nextCursor: more ? page[page.length - 1]!.id : null } };
      },
    },
    {
      method: "GET",
      path: "/api/v1/admin/ai/calls/summary",
      access: "admin",
      operationId: "summariseAiCalls",
      handler: (ctx) => {
        const by = (ctx.url.searchParams.get("by") ?? "day") as Grouping;
        if (!(groupings as readonly string[]).includes(by)) throw invalid("by");
        return { status: 200, json: { by, items: ai.records.aggregate(filterOf(ctx.url.searchParams), by) } };
      },
    },
    {
      method: "GET",
      path: "/api/v1/admin/ai/calls/export",
      access: "admin",
      operationId: "exportAiCalls",
      handler: (ctx) => ({
        status: 200,
        text: ai.records.csv(filterOf(ctx.url.searchParams)),
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="lore-ai-calls.csv"',
        },
      }),
    },
    {
      method: "GET",
      path: "/api/v1/admin/ai/passages",
      access: "admin",
      operationId: "getPassageRuns",
      handler: () => ({ status: 200, json: { items: passages.waiting() } }),
    },
    {
      method: "POST",
      path: "/api/v1/admin/ai/passages/approve",
      access: "admin",
      operationId: "approvePassageRuns",
      handler: async (ctx) => {
        const b = await object(ctx);
        const ids = b["bookIds"];
        if (ids !== undefined && (!Array.isArray(ids) || !ids.every((x) => typeof x === "string") || ids.length > 1000))
          throw invalid("bookIds");
        return { status: 200, json: { approved: passages.approve(ids as string[] | undefined, me(ctx).userId) } };
      },
    },
  ];
}
