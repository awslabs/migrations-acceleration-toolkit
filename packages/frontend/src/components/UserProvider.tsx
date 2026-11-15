/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { createContext, useContext, FC, PropsWithChildren } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useBackend } from '../hooks/useBackend';

export type CurrentUser = {
  name: string;
  email?: string;
  claims: Record<string, unknown>;
  groups: string[];
  /** Names of the system roles held, directly or via a Cognito group. */
  systemRoles: string[];
  /**
   * The caller's effective **global** permissions, as concrete keys: the backend
   * expands wildcards, so this list can be tested by membership.
   */
  permissions: string[];
  /**
   * Whether the user holds a global permission (R12, design §9).
   *
   * Presentation only: the backend has already decided, and every endpoint behind
   * a gated control refuses independently. This exists so the UI does not *offer*
   * an action that would be refused — never as the thing that prevents it.
   *
   * Migration-scoped permissions are per-migration and are not in this set; a
   * migration page fetches its own with `permissions.getEffective`.
   */
  can: (permission: string) => boolean;
};

const UserContext = createContext<CurrentUser | null>(null);

/**
 * Why {@link useCurrentUser} is `null`, which the user object alone cannot say.
 *
 * `null` means both "not arrived yet" and "the read failed", and anything that *waits*
 * for the user has to tell those apart: treating a failure as "still loading" waits
 * forever. `'unavailable'` is the signal to stop waiting and degrade.
 */
export type LoadState = 'loading' | 'ready' | 'unavailable';

const UserStateContext = createContext<LoadState>('loading');

export const UserProvider: FC<PropsWithChildren> = ({ children }) => {
  const api = useBackend();
  const { data, isError } = useQuery(api.users.getCurrentUser.queryOptions());

  const user: CurrentUser | null = data
    ? {
        ...data,
        systemRoles: data.systemRoles ?? [],
        permissions: data.permissions ?? [],
        // Membership, not matching: the backend already expanded its wildcards,
        // which is what keeps the wildcard rule in one place.
        can: (permission: string) =>
          (data.permissions ?? []).includes(permission),
      }
    : null;

  const state: LoadState = data ? 'ready' : isError ? 'unavailable' : 'loading';

  return (
    <UserContext.Provider value={user}>
      <UserStateContext.Provider value={state}>
        {children}
      </UserStateContext.Provider>
    </UserContext.Provider>
  );
};

export const useCurrentUser = (): CurrentUser | null => useContext(UserContext);

/**
 * Whether the current user has arrived, is still coming, or could not be read.
 *
 * Deliberately a second hook rather than a change to {@link useCurrentUser}'s return:
 * that one is shared with engine pilets (`piral.tsx`), so its shape is part of an
 * external contract and widening it would break them.
 */
export const useCurrentUserState = (): LoadState =>
  useContext(UserStateContext);

/**
 * Whether the current user holds a permission.
 *
 * Answers `false` while the user is still loading, so a gated control appears once
 * it is known to be allowed rather than flickering into view and then out again.
 */
export const useCan = (permission: string): boolean => {
  const user = useCurrentUser();
  return user?.can(permission) ?? false;
};
