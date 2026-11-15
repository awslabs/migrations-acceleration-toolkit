/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/** A router destination split into the parts `navigate()` expects. */
export interface ParsedInternalHref {
  /** Pathname to match. Always starts with "/". */
  to: string;
  /** Search params, or undefined when the href carries none. */
  search?: Record<string, string>;
}

/**
 * Split an in-app href into the pathname and search params `navigate()` needs.
 *
 * TanStack matches `to` as a pathname, so a query string left in it is taken
 * literally and the params are silently lost. Links the agent sends rely on
 * those params to reveal records shown in a side panel (a note's consolePath
 * carries ?noteId), so they have to be separated out.
 *
 * Parsing against a dummy origin handles the cases hand-splitting gets wrong:
 * later "?" characters stay in the query rather than being truncated away, a
 * fragment is dropped instead of being glued onto the last param, and a
 * query-only href keeps a usable "/" pathname instead of an empty one.
 */
export function parseInternalHref(href: string): ParsedInternalHref {
  let url: URL;
  try {
    url = new URL(href, 'https://mat.invalid');
  } catch {
    // Not parseable as a path — hand it over untouched and let the router
    // decide, rather than navigating somewhere the caller didn't ask for.
    return { to: href };
  }

  const search = Object.fromEntries(url.searchParams);

  return {
    to: url.pathname,
    search: Object.keys(search).length > 0 ? search : undefined,
  };
}
