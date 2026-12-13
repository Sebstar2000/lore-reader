// SPDX-License-Identifier: AGPL-3.0-only
import type { Meta } from "#lib/types.ts";
import { api } from "#lib/server/api.ts";
import type { LayoutServerLoad } from "./$types";

const fallbackMeta: Meta = {
  displayName: "Lore",
  serverVersion: "",
  signInMethods: ["password"],
  aiConversationConfigured: false,
  sourceCodeUrl: "https://github.com/Sebstar2000/lore-reader",
};

export const load: LayoutServerLoad = async (event) => {
  const meta = await api<Meta>(event, "GET", "/api/v1/meta");
  return { meta: meta.ok ? meta.data : fallbackMeta, user: event.locals.user };
};
