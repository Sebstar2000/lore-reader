// SPDX-License-Identifier: AGPL-3.0-only
// The route table check behind the route guard test (SRV-35, SRV-70). Admin routes live under
// /api/v1/admin/ and must declare the `admin` level (and no other route may); the public routes must equal
// the reviewed snapshot in public-routes.json, which mirrors the public list in architecture §8. Routes in
// its `devOnly` list (the dev-agent sign-in, SRV-28) may be public but exist only when their flag is set.
import type { RouteDef } from "./router.ts";

export const adminPrefix = "/api/v1/admin/";

export function routeKey(r: Pick<RouteDef, "method" | "path">): string {
  return `${r.method} ${r.path}`;
}

/** Every way the route table breaks the guard rules, as readable lines; empty when it is sound. */
export interface PublicSnapshot {
  routes: readonly string[];
  devOnly: readonly string[];
}

export function routeGuardProblems(routes: readonly RouteDef[], snapshot: PublicSnapshot): string[] {
  const problems: string[] = [];
  for (const r of routes) {
    const underAdmin = r.path.startsWith(adminPrefix);
    if (underAdmin && r.access !== "admin") problems.push(`${routeKey(r)} is an admin route without the admin level`);
    if (!underAdmin && r.access === "admin") problems.push(`${routeKey(r)} has the admin level outside ${adminPrefix}`);
  }
  const actual = routes
    .filter((r) => r.access === "public")
    .map(routeKey)
    .filter((k) => !snapshot.devOnly.includes(k))
    .sort();
  const expected = [...snapshot.routes].sort();
  for (const k of actual)
    if (!expected.includes(k)) problems.push(`${k} is public but not in the reviewed public list`);
  for (const k of expected)
    if (!actual.includes(k)) problems.push(`${k} is in the reviewed public list but not public`);
  return problems;
}
