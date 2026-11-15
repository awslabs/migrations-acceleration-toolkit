/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Shared hooks for engine queries.
 * Engine URLs are now resolved server-side via PUBLIC_BASE_URL,
 * so no client-side URL rewriting is needed.
 */
import { useBackend } from './useBackend';
import { useQuery } from '@tanstack/react-query';

/**
 * Wrapper around engines.listEngines.
 */
export function useListEnginesQuery(opts?: {
  enabled?: boolean;
  refetchInterval?: number;
}) {
  const api = useBackend();
  return useQuery({
    ...api.engines.listEngines.queryOptions(),
    ...opts,
  });
}

/**
 * Wrapper around engines.getEngine.
 */
export function useGetEngineQuery(
  engineId: string,
  opts?: { enabled?: boolean; refetchInterval?: number },
) {
  const api = useBackend();
  return useQuery({
    ...api.engines.getEngine.queryOptions({ engineId }),
    ...opts,
  });
}

/**
 * The engines a page can actually *use*: ready engines, their pilet URL, and the
 * dashboard each ships for a migration.
 *
 * This is the read for everything outside engine administration — resolving an
 * engine's URL to mount its pilet on a task or migration page, and asking whether any
 * engine is ready at all. It goes to the **public** bootstrap endpoint rather than
 * `engines.listEngines`, because those pages are opened by migration *members*, who
 * hold no `platform:engine.view`: with enforcement on, using the administrative read
 * here cost them the engine UI entirely (design §9.1).
 *
 * Use {@link useListEnginesQuery} only where the administrative payload — container
 * status, ports, image, config — is what the page is about.
 */
export function useReadyEnginesQuery(opts?: {
  enabled?: boolean;
  refetchInterval?: number;
}) {
  const api = useBackend();
  return useQuery({
    ...api.engines.listPilets.queryOptions(),
    ...opts,
  });
}
