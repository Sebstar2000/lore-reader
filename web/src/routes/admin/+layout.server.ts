// SPDX-License-Identifier: AGPL-3.0-only
// Admin pages are for admins only; the API checks every call again (SRV-34).
import { error } from "@sveltejs/kit";
import { messages } from "#lib/messages.ts";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = (event) => {
  if (event.locals.user?.role !== "admin") error(403, messages.forbidden);
};
