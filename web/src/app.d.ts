// SPDX-License-Identifier: AGPL-3.0-only
import type { Me } from "#lib/types.ts";

declare global {
  namespace App {
    interface Locals {
      /** The signed-in user, read from the API for every request (never from browser storage, WEB-I4). */
      user: Me | null;
      /** Set-Cookie headers from API calls made for this request, passed on to the browser. */
      setCookies: string[];
    }
    interface Platform {
      /** Calls the public API as the browser that made this request (WEB-1). Set by the Lore server. */
      api?: (path: string, init?: RequestInit) => Promise<Response>;
    }
    interface Error {
      message: string;
    }
  }
}

export {};
