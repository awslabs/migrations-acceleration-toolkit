/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback } from 'react';
import { useAuth } from 'react-oidc-context';

/**
 * Returns an instance of fetch which includes the cognito JWT (if present).
 *
 * The returned function is memoised on the id token rather than rebuilt on every
 * render. Callers memoise their clients on this value — `BackendClientProvider`
 * and `KiroAgentClientProvider` both do `useMemo(() => createClient(fetch),
 * [fetch])` — so an unstable identity here meant a brand new tRPC client, and
 * with it a brand new `createWSClient` WebSocket, on every render of those
 * providers, with no teardown of the previous one. Each new socket re-subscribed
 * and started another server-side poll loop.
 */
export const useFetch = (): typeof fetch => {
  const auth = useAuth();
  const idToken = auth?.user?.id_token;

  return useCallback<typeof fetch>(
    (url, init) => {
      const headers = {
        Authorization: `Bearer ${idToken ?? 'NO_AUTH!'}`,
      };
      const existingHeaders = init?.headers;

      return fetch(url, {
        ...init,
        headers: !existingHeaders
          ? headers
          : existingHeaders instanceof Headers
            ? (() => {
                const h = new Headers(existingHeaders);
                Object.entries(headers).forEach(([k, v]) => h.append(k, v));
                return h;
              })()
            : Array.isArray(existingHeaders)
              ? [...existingHeaders, ...Object.entries(headers)]
              : { ...existingHeaders, ...headers },
      });
    },
    [idToken],
  );
};
