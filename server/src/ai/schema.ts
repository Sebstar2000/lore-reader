// SPDX-License-Identifier: AGPL-3.0-only
// The portable JSON Schema subset (AI-6) and the validator `structured` runs on every result, whatever
// the provider claims (AI-5). The subset: objects, arrays, strings, numbers, integers, booleans, enums,
// required fields, descriptions; no references, so no recursion. Facet schemas use only this, so a facet
// works on every adapter.

export type PortableSchema =
  | {
      type: "object";
      properties: Record<string, PortableSchema>;
      required?: string[];
      additionalProperties?: boolean;
      description?: string;
    }
  | { type: "array"; items: PortableSchema; minItems?: number; maxItems?: number; description?: string }
  | { type: "string"; enum?: string[]; minLength?: number; maxLength?: number; description?: string }
  | { type: "number" | "integer"; enum?: number[]; minimum?: number; maximum?: number; description?: string }
  | { type: "boolean"; description?: string };

const allowedKeys: Record<string, ReadonlySet<string>> = {
  object: new Set(["type", "properties", "required", "additionalProperties", "description"]),
  array: new Set(["type", "items", "minItems", "maxItems", "description"]),
  string: new Set(["type", "enum", "minLength", "maxLength", "description"]),
  number: new Set(["type", "enum", "minimum", "maximum", "description"]),
  integer: new Set(["type", "enum", "minimum", "maximum", "description"]),
  boolean: new Set(["type", "description"]),
};

/** Problems that put a schema outside the portable subset; empty when it is inside. */
export function checkPortable(schema: unknown, path = "$"): string[] {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return [`${path}: not a schema object`];
  const s = schema as Record<string, unknown>;
  const type = s["type"];
  if (typeof type !== "string" || !(type in allowedKeys))
    return [`${path}: type must be one of ${Object.keys(allowedKeys).join(", ")}`];
  const out: string[] = [];
  for (const k of Object.keys(s))
    if (!allowedKeys[type]!.has(k)) out.push(`${path}: "${k}" is outside the portable subset`);
  if (type === "object") {
    const props = s["properties"];
    if (typeof props !== "object" || props === null || Array.isArray(props)) out.push(`${path}: properties required`);
    else for (const [k, v] of Object.entries(props)) out.push(...checkPortable(v, `${path}.${k}`));
    const req = s["required"];
    if (req !== undefined) {
      if (!Array.isArray(req) || !req.every((r) => typeof r === "string"))
        out.push(`${path}: required must list names`);
      else
        for (const r of req)
          if (!(props && r in (props as object))) out.push(`${path}: required "${r}" is not a property`);
    }
  }
  if (type === "array") out.push(...checkPortable(s["items"], `${path}[]`));
  return out;
}

/** Validation errors of `value` against `schema` (portable subset); empty when it is valid. */
export function validate(schema: PortableSchema, value: unknown, path = "$"): string[] {
  switch (schema.type) {
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${path}: expected an object`];
      const v = value as Record<string, unknown>;
      const out: string[] = [];
      for (const r of schema.required ?? []) if (!(r in v)) out.push(`${path}.${r}: required`);
      for (const [k, item] of Object.entries(v)) {
        const sub = schema.properties[k];
        if (sub) out.push(...validate(sub, item, `${path}.${k}`));
        else if (schema.additionalProperties === false) out.push(`${path}.${k}: not allowed`);
      }
      return out;
    }
    case "array": {
      if (!Array.isArray(value)) return [`${path}: expected an array`];
      const out: string[] = [];
      if (schema.minItems !== undefined && value.length < schema.minItems)
        out.push(`${path}: fewer than ${schema.minItems} items`);
      if (schema.maxItems !== undefined && value.length > schema.maxItems)
        out.push(`${path}: more than ${schema.maxItems} items`);
      value.forEach((item, i) => out.push(...validate(schema.items, item, `${path}[${i}]`)));
      return out;
    }
    case "string": {
      if (typeof value !== "string") return [`${path}: expected a string`];
      if (schema.enum && !schema.enum.includes(value)) return [`${path}: not one of the allowed values`];
      if (schema.minLength !== undefined && value.length < schema.minLength) return [`${path}: too short`];
      if (schema.maxLength !== undefined && value.length > schema.maxLength) return [`${path}: too long`];
      return [];
    }
    case "number":
    case "integer": {
      if (typeof value !== "number" || !Number.isFinite(value)) return [`${path}: expected a number`];
      if (schema.type === "integer" && !Number.isInteger(value)) return [`${path}: expected an integer`];
      if (schema.enum && !schema.enum.includes(value)) return [`${path}: not one of the allowed values`];
      if (schema.minimum !== undefined && value < schema.minimum) return [`${path}: below ${schema.minimum}`];
      if (schema.maximum !== undefined && value > schema.maximum) return [`${path}: above ${schema.maximum}`];
      return [];
    }
    case "boolean":
      return typeof value === "boolean" ? [] : [`${path}: expected a boolean`];
  }
}

/** Parse model output as JSON, tolerating a fenced code block around it (prompt-only mode). */
export function parseJsonOutput(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/.exec(trimmed);
  try {
    return { ok: true, value: JSON.parse(fenced ? fenced[1]! : trimmed) };
  } catch {
    return { ok: false, error: "$: not valid JSON" };
  }
}
