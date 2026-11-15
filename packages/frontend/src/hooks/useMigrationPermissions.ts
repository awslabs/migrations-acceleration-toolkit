/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';

import { useBackend } from './useBackend';

/**
 * What the caller may do **inside one migration** (design §9).
 *
 * Global permissions come with the user (`useCurrentUser`), but migration-scoped
 * ones depend on which migration is being looked at — a user may administer one and
 * be unable to open another — so they are read per migration rather than held in the
 * shell. The backend expands its own wildcards here too, so this is a membership
 * test and there is still only one implementation of the matching rule.
 *
 * `can` answers `false` while the read is in flight, so a control appears once it is
 * known to be allowed instead of flickering in and out.
 *
 * Presentation only: every endpoint behind a gated control refuses on its own (R9).
 */
export function useMigrationPermissions(migrationId: string | undefined): {
  can: (permission: string) => boolean;
  isLoading: boolean;
  /**
   * The read failed. Reported separately because `isLoading` goes `false` on failure
   * just as it does on success, which makes "refused" and "could not be asked"
   * indistinguishable from `can` alone — see `useCanCallState`.
   *
   * On its own this does **not** mean `can` is unusable: a failed *refetch* leaves the
   * previous answer in place, so pair it with `hasData`.
   */
  isError: boolean;
  /**
   * Whether `can` has a real answer to give, from this fetch or a previous one.
   *
   * This read has no `staleTime`, so it refetches on window focus, reconnect and
   * remount — and a refetch that fails sets `isError` while keeping the last good
   * `data`. A caller that treats `isError` alone as "no answer" therefore throws away
   * an answer it still has.
   */
  hasData: boolean;
} {
  const api = useBackend();
  const { data, isLoading, isError } = useQuery({
    ...api.permissions.getEffective.queryOptions({ migrationId }),
    enabled: Boolean(migrationId),
  });

  const can = useCallback(
    (permission: string) => (data?.permissions ?? []).includes(permission),
    [data],
  );

  return { can, isLoading, isError, hasData: data !== undefined };
}
