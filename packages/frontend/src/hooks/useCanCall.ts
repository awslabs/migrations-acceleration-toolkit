/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';

import { useBackend } from './useBackend';
import {
  type LoadState,
  useCurrentUser,
  useCurrentUserState,
} from '../components/UserProvider';
import { useMigrationPermissions } from './useMigrationPermissions';

/**
 * The policy table read, in one place so the two hooks below cannot come to disagree
 * about its caching. One request for the whole table, cached for the session: it is
 * small, identical for every caller, and only changes when the build does.
 *
 * The return type is inferred on purpose. Annotating it as `Parameters<typeof useQuery>[0]`
 * widens it to `UseQueryOptions<unknown, …>`, which the branded options tRPC hands back
 * are not assignable to — and it would also throw away the result type, forcing every
 * caller to cast `data` back into shape.
 */
const actionPermissionsQuery = (api: ReturnType<typeof useBackend>) => ({
  ...api.system.actionPermissions.queryOptions(),
  staleTime: Infinity,
  gcTime: Infinity,
});

/**
 * Whether the caller may make a given API call — asked by **procedure path**, not by
 * permission name.
 *
 * Gating a control on a hand-copied permission string is how a gate drifts from the check
 * it mirrors. Not hypothetical: Cancel was gated on `platform:migration.cancel` while its
 * call goes through `migrations.update` (`migration:details.edit`), so a Migration Admin
 * found Cancel disabled on their own migration and a Migration Manager found it enabled
 * and was then refused. Naming the *call* removes the opportunity — the requirement comes
 * from the same policy table the backend enforces (`system.actionPermissions`).
 *
 * Presentation only: every endpoint refuses on its own (R9). This decides what the
 * console *offers*.
 *
 * Pass the migration a page is about, and migration-scoped calls are answered for it:
 *
 * ```ts
 * const canCall = useCanCall(migrationId);
 * <Button disabled={!canCall('migrations.update')}>Edit</Button>
 * ```
 *
 * Answers `false` while anything it depends on is loading, so a control appears once it
 * is known to be allowed rather than flickering in and out.
 */
export function useCanCall(
  migrationId?: string,
): (path: string, task?: string) => boolean {
  const api = useBackend();
  const user = useCurrentUser();
  const { can: canInMigration } = useMigrationPermissions(migrationId);

  const { data } = useQuery(actionPermissionsQuery(api));

  return useCallback(
    (path: string, task?: string) => {
      const entry = data?.actions.find((action) => action.path === path);
      // Unknown path, or the table has not arrived: do not offer the control. Every
      // procedure has an entry (`policy.test.ts` enforces that), so an unknown path is a
      // typo — and defaulting to `true` would put the flicker back.
      if (!entry) return false;

      switch (entry.kind) {
        // Nothing to hold.
        case 'public':
        case 'callback':
          return true;
        // A read that narrows its rows rather than refusing (R10).
        case 'filtered':
          return true;
        case 'engineTask':
          // The permission is the task's own `<engine>:<task>` name, which the path
          // cannot tell us. Given one, check it; otherwise fall back to the coarse
          // permission the entry names, and if it names none leave the decision to the
          // endpoint rather than pretending to know.
          if (task) return canInMigration(task);
          return entry.permission
            ? holds(entry.permission, user, canInMigration, migrationId)
            : true;
        case 'migration':
          // Meaningless unscoped: without a migration there is nothing to be a member of.
          if (!migrationId || !entry.permission) return false;
          return canInMigration(entry.permission);
        case 'global':
          return entry.permission
            ? (user?.can(entry.permission) ?? false)
            : true;
        default:
          // A kind this build does not know about: treat it as gated rather than open.
          return false;
      }
    },
    [data, user, canInMigration, migrationId],
  );
}

/**
 * Whether {@link useCanCall} can give a real answer yet — or never will.
 *
 * `useCanCall` reports `false` while anything it depends on is loading. That is the right
 * default for a **control** — it appears once it is known to be allowed, rather than
 * flickering in and then out. It is the wrong default for a **region of a page**: showing
 * "there is nothing here" to a caller whose permissions have simply not arrived is a wrong
 * answer that is then replaced, where waiting would have been the truth.
 *
 * Three states, and the third one is the one that bites:
 *
 * - `'loading'` — no answer yet. Keep waiting; do not conclude "not permitted".
 * - `'ready'` — `useCanCall` can be trusted.
 * - `'unavailable'` — the policy table or the user could not be read, so there will
 *   **never** be an answer. A two-state "ready?" boolean collapses this into `'loading'`
 *   and any region waiting on it spins forever, because both reads are
 *   `staleTime: Infinity` and so never retry on their own.
 *
 * On `'unavailable'` a caller must stop waiting. The useful default is to make the
 * request anyway and let the endpoint decide: this gate only ever existed to avoid a
 * request known to be refused, and every endpoint enforces independently (R9) — so
 * "ask and find out" is exactly the behaviour that predates the gate, and it is safe.
 *
 * Most callers want {@link useReadGate}, which applies that rule for them.
 *
 * The underlying reads are shared with `useCanCall` (same query keys), so asking both
 * costs no extra request.
 */
export function useCanCallState(migrationId?: string): LoadState {
  const api = useBackend();
  const userState = useCurrentUserState();
  const {
    isLoading: migrationPermissionsLoading,
    isError: migrationPermissionsFailed,
    hasData: migrationPermissionsAnswered,
  } = useMigrationPermissions(migrationId);

  const { data, isError } = useQuery(actionPermissionsQuery(api));

  // **Data wins over error**, the same way `UserProvider` resolves its own state. A
  // failed *refetch* in TanStack Query sets `isError` while keeping the last good
  // `data`, so a read can be in the error state and still have a perfectly usable
  // answer — and `permissions.getEffective` has no `staleTime`, so it refetches on
  // window focus and reconnect and can land there from a single blip. Reading `isError`
  // first turned that blip into `'unavailable'`, which makes `shouldRead` return `true`
  // for *every* path — firing exactly the requests-known-to-be-refused this gate exists
  // to stop, for a caller whose permissions were never actually in doubt.
  //
  // So a read is only unanswerable when it has failed **and** has nothing cached. The
  // migration one still needs the `Boolean(migrationId)` guard: without a migration its
  // query is disabled, so neither flag says anything.
  const tableUnavailable = isError && !data;
  const migrationUnavailable =
    Boolean(migrationId) &&
    migrationPermissionsFailed &&
    !migrationPermissionsAnswered;

  // Unavailable wins over loading: if a read has failed with nothing to fall back on,
  // no amount of further waiting produces an answer.
  if (tableUnavailable || userState === 'unavailable' || migrationUnavailable) {
    return 'unavailable';
  }
  if (!data || userState === 'loading') return 'loading';
  return migrationPermissionsLoading ? 'loading' : 'ready';
}

/**
 * The gate for a read that **populates a region of a page**, rather than one that
 * enables a control.
 *
 * `useCanCall` alone is the wrong gate for a read, in two directions, and this exists so
 * that neither has to be rediscovered per call site:
 *
 * - While the permission answer is in flight it reports `false`, so a region keyed off it
 *   claims "there is nothing here" and then replaces that with the real data.
 * - If the answer can never arrive it reports `false` **for good** — both reads are
 *   `staleTime: Infinity` and never retry — so the read is never issued at all, and a
 *   failure in an unrelated request silently removes a feature from users who are
 *   perfectly entitled to it. That is a regression against simply making the request,
 *   which is what every one of these sites did before being gated.
 *
 * So: issue the read when the caller is known to be allowed, **or** when there is no way
 * to find out. The latter is safe because skipping a request is only ever an optimization
 * against a refusal we can predict, and every endpoint enforces independently (R9).
 *
 * ```ts
 * const gate = useReadGate();
 * const { data } = useQuery({ ...options, enabled: gate.shouldRead('resources.listDashboards') });
 * // …and render a loading state, not an empty one, while `gate.waiting`.
 * ```
 */
export function useReadGate(migrationId?: string): {
  /** Whether to issue the read behind `path`. */
  shouldRead: (path: string, task?: string) => boolean;
  /** The answer is still coming: show a loading state rather than an empty one. */
  waiting: boolean;
} {
  const canCall = useCanCall(migrationId);
  const state = useCanCallState(migrationId);

  const shouldRead = useCallback(
    (path: string, task?: string) =>
      state === 'unavailable' || (state === 'ready' && canCall(path, task)),
    [state, canCall],
  );

  return { shouldRead, waiting: state === 'loading' };
}

/**
 * A global permission satisfies a migration-scoped requirement too (the backend elevates
 * `platform:*` and `platform:migration.viewAll` — design §6), so both sets are consulted.
 */
function holds(
  permission: string,
  user: ReturnType<typeof useCurrentUser>,
  canInMigration: (permission: string) => boolean,
  migrationId?: string,
): boolean {
  if (user?.can(permission)) return true;
  return migrationId ? canInMigration(permission) : false;
}
