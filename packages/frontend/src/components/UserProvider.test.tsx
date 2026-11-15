/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import {
  UserProvider,
  useCan,
  useCurrentUser,
  useCurrentUserState,
} from './UserProvider';

// What getCurrentUser answers, per test. `pending` holds the query open so a test
// can assert what the UI does while the caller's permissions are still unknown, and
// `failing` makes it reject so "could not be read" can be told from "not yet".
let currentUser: Record<string, unknown> | undefined;
let pending = false;
let failing = false;

vi.mock('../hooks/useBackend', () => ({
  useBackend: () => ({
    users: {
      getCurrentUser: {
        queryOptions: () => ({
          queryKey: ['users', 'getCurrentUser'],
          queryFn: async () => {
            if (failing) throw new Error('getCurrentUser is unreachable');
            if (pending) await new Promise(() => undefined);
            return currentUser;
          },
        }),
      },
    },
  }),
}));

function Probe({ permission }: { permission: string }) {
  const user = useCurrentUser();
  const allowed = useCan(permission);
  return (
    <div>
      <span data-testid="name">{user?.name ?? 'no user'}</span>
      <span data-testid="roles">{(user?.systemRoles ?? []).join(',')}</span>
      <span data-testid="can">{String(allowed)}</span>
      <span data-testid="can-method">{String(user?.can(permission))}</span>
      <span data-testid="state">{useCurrentUserState()}</span>
    </div>
  );
}

const text = (testId: string) => screen.getByTestId(testId).textContent;

function renderProbe(
  user: Record<string, unknown> | undefined,
  permission: string,
  { loading = false, fails = false } = {},
) {
  currentUser = user;
  pending = loading;
  failing = fails;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <UserProvider>
        <Probe permission={permission} />
      </UserProvider>
    </QueryClientProvider>,
  );
}

describe('UserProvider', () => {
  it('answers can() by membership of the expanded permission list', async () => {
    renderProbe(
      {
        name: 'reader',
        claims: {},
        groups: [],
        systemRoles: ['Report Manager'],
        // Concrete keys: the backend expands its own wildcards, so the UI needs
        // no matcher of its own.
        permissions: ['platform:dashboard.create', 'platform:metric.view'],
      },
      'platform:dashboard.create',
    );

    await waitFor(() => expect(text('name')).toBe('reader'));
    expect(text('roles')).toBe('Report Manager');
    expect(text('can')).toBe('true');
    expect(text('can-method')).toBe('true');
  });

  it('answers false for a permission the caller does not hold', async () => {
    renderProbe(
      {
        name: 'reader',
        claims: {},
        groups: [],
        systemRoles: [],
        permissions: ['platform:metric.view'],
      },
      'platform:engine.view',
    );

    await waitFor(() => expect(text('name')).toBe('reader'));
    expect(text('can')).toBe('false');
  });

  it('does not treat a wildcard the server did not expand as a match', async () => {
    // `can()` is membership, deliberately: expansion belongs to the backend so
    // there is one implementation of the wildcard rule. A stray `platform:*`
    // therefore grants nothing here rather than granting everything.
    renderProbe(
      {
        name: 'admin',
        claims: {},
        groups: [],
        systemRoles: ['System Admin'],
        permissions: ['platform:*'],
      },
      'platform:engine.view',
    );

    await waitFor(() => expect(text('name')).toBe('admin'));
    expect(text('can')).toBe('false');
  });

  it('answers false while the caller is still unknown', () => {
    renderProbe(undefined, 'platform:engine.view', { loading: true });

    expect(text('name')).toBe('no user');
    expect(text('can')).toBe('false');
  });

  it('survives a response carrying no permissions', async () => {
    renderProbe(
      { name: 'legacy', claims: {}, groups: [] },
      'platform:engine.view',
    );

    await waitFor(() => expect(text('name')).toBe('legacy'));
    expect(text('can')).toBe('false');
    expect(text('roles')).toBe('');
  });

  /**
   * `useCurrentUser()` is `null` for two unrelated reasons — not arrived, and could not
   * be read — and anything that *waits* for the user has to tell them apart. Treating a
   * failure as "still loading" waits forever, which is what the second review round of
   * !435 found behind a permanent spinner.
   */
  describe('useCurrentUserState', () => {
    it('reports loading while the read is in flight', () => {
      renderProbe(undefined, 'platform:engine.view', { loading: true });

      expect(text('state')).toBe('loading');
      expect(text('name')).toBe('no user');
    });

    it('reports ready once the user has arrived', async () => {
      renderProbe(
        { name: 'reader', claims: {}, groups: [], permissions: [] },
        'platform:engine.view',
      );

      await waitFor(() => expect(text('state')).toBe('ready'));
    });

    it('reports unavailable — not loading — when the read fails', async () => {
      // The distinction the user object alone cannot make: `name` is "no user" in both
      // this case and the loading one above.
      renderProbe(undefined, 'platform:engine.view', { fails: true });

      await waitFor(() => expect(text('state')).toBe('unavailable'));
      expect(text('name')).toBe('no user');
    });
  });
});
