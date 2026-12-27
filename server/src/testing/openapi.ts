// SPDX-License-Identifier: AGPL-3.0-only
// Test helper: whether a response body matches a schema the API document describes, for suites whose data
// the contract test does not build (a book with extracted ideas, a conversation with turns).
import { readFileSync } from "node:fs";
import path from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { parse } from "yaml";

const file = path.resolve(import.meta.dirname, "../../../api/openapi.yaml");
let ajv: InstanceType<typeof Ajv2020> | undefined;

/** What is wrong with a body under `#/components/schemas/<name>`, or null. */
export function schemaErrors(name: string, body: unknown): string | null {
  if (!ajv) {
    ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
    ajv.addSchema({ $id: "openapi", ...(parse(readFileSync(file, "utf8")) as object) });
  }
  const check = ajv.getSchema(`openapi#/components/schemas/${name}`);
  if (!check) return `no schema ${name}`;
  return check(body) ? null : JSON.stringify(check.errors);
}
