/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { useCanCall, useCanCallState, useReadGate } from './useCanCall';

/**
 * The policy table as the backend reports it, trimmed to one entry per kind. Real paths
 * and real permissions, so a rename on either side shows up here.
 */
const ACTIONS = [
  { path: 'healthcheck', kind: 'public' as const },
  {
    path: 'engines.startEngine',
    kind: 'global' as const,
    permission: 'platform:engine.start',
  },
  {
    path: 'migrations.update',
    kind: 'migration' as const,
    permission: 'migration:details.edit',
  },
  {
    path: 'migrations.delete',
    kind: 'global' as const,
    permission: 'platform:migration.delete',
  },
  { path: 'migrations.invoke', kind: 'engineTask' as const },
  {
    path: 'tasks.list',
    kind: 'filtered' as const,
    permission: 'migration:details.view',
  },
  {
    path: 'migrations.asyncTaskCallback',
    kind: 'callback' as const,
  },
];

let globalPermissions: string[] = [];
let migrationScoped: string[] = [];
let tableLoaded = true;
/** `'never'` stands for a read that fails rather than one that is slow. */
let tableAvailable: boolean | 'never' = true;
let userState: 'loading' | 'ready' | 'unavailable' = 'ready';
let migrationPermissionsLoading = false;
let migrationPermissionsFailed = false;
/** A failed *refetch* keeps the previous answer; a failed first fetch has none. */
let migrationPermissionsHasData = true;

vi.mock('../components/UserProvider', () => ({
  useCurrentUser: () => ({
    name: 'user',
    claims: {},
    groups: [],
    systemRoles: [],
    permissions: globalPermissions,
    can: (permission: string) => globalPermissions.includes(permission),
  }),
  useCurrentUserState: () => userState,
}));

/**
 * Both answers below are reported **unconditionally** — they do not repeat the real
 * hook's "only answers for a migration" behaviour — and that is the point.
 *
 * A mock that applies a condition the code under test is also supposed to apply does the
 * code's job for it, and the test then passes with the real guard deleted. Both of these
 * were gated on `!!migrationId` and both hid a guard that way: `can` hid `useCanCall`'s
 * unscoped check, and `isError` hid `useCanCallState`'s. Each was confirmed by deleting
 * the guard and watching the test still pass.
 *
 * So these are deliberately willing to answer where the real hooks would not: neither
 * hook may *depend* on its dependency declining to answer.
 */
vi.mock('./useMigrationPermissions', () => ({
  useMigrationPermissions: (_migrationId?: string) => ({
    can: (permission: string) => migrationScoped.includes(permission),
    isLoading: migrationPermissionsLoading,
    isError: migrationPermissionsFailed,
    hasData: migrationPermissionsHasData,
  }),
}));

vi.mock('./useBackend', () => ({
  useBackend: () => ({
    system: {
      actionPermissions: {
        queryOptions: () => ({
          queryKey: ['system', 'actionPermissions'],
          queryFn: async () => {
            if (tableAvailable === 'never') {
              throw new Error('actionPermissions is unreachable');
            }
            if (!tableLoaded) await new Promise(() => undefined);
            return { actions: ACTIONS };
          },
        }),
      },
    },
  }),
}));

function Probe({
  migrationId,
  paths,
}: {
  migrationId?: string;
  paths: [string, string?][];
}) {
  const canCall = useCanCall(migrationId);
  return (
    <div>
      {paths.map(([path, task]) => (
        <span key={`${path}:${task ?? ''}`} data-testid={path}>
          {String(canCall(path, task))}
        </span>
      ))}
    </div>
  );
}

function renderProbe(paths: [string, string?][], migrationId?: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <Probe migrationId={migrationId} paths={paths} />
    </QueryClientProvider>,
  );
}

const answer = (path: string) => screen.getByTestId(path).textContent;

/**
 * Render, and wait until the policy table has arrived — proved by a `public` path
 * turning `true`, since before the table every path answers `false`.
 *
 * **Any test whose expected answer is `false` needs this.** `false` is also the
 * pre-load answer for everything, so `waitFor(() => expect(…).toBe('false'))` succeeds
 * on its *first* attempt and never actually waits — the assertion then describes the
 * loading state rather than the behaviour it names. Two tests here passed with the
 * guard they covered deleted, for precisely that reason.
 */
async function renderProbeWithTableSettled(
  paths: [string, string?][],
  migrationId?: string,
) {
  const rendered = renderProbe([...paths, ['healthcheck']], migrationId);
  await waitFor(() => expect(answer('healthcheck')).toBe('true'));
  return rendered;
}

function StateProbe({ migrationId }: { migrationId?: string }) {
  return <span data-testid="state">{useCanCallState(migrationId)}</span>;
}

function renderStateProbe(migrationId?: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // A fresh element each time, deliberately: React bails out of re-rendering an
  // element that is referentially identical, which would silently make a `rerender`
  // after changing a mock a no-op — and the assertion after it meaningless.
  const element = () => (
    <QueryClientProvider client={queryClient}>
      <StateProbe migrationId={migrationId} />
    </QueryClientProvider>
  );
  const rendered = render(element());
  // Same `queryClient`, so a re-render keeps whatever the table query has cached, and a
  // test can force a refetch through it.
  return {
    ...rendered,
    again: () => rendered.rerender(element()),
    queryClient,
  };
}

const state = () => screen.getByTestId('state').textContent;

/**
 * Render, then wait until the policy table has definitely arrived.
 *
 * Needed because every one of the three inputs produces `'loading'`, so a synchronous
 * assertion cannot say *which* one caused it — the table is always in flight on the
 * first render, so such a test passes even if the branch it names is deleted. (It was:
 * two of these asserted synchronously and survived deleting both branches under test.)
 * Settling the table first is what makes a later `'loading'` attributable.
 */
async function renderWithTableSettled(migrationId?: string) {
  const rendered = renderStateProbe(migrationId);
  await waitFor(() => expect(state()).toBe('ready'));
  return rendered;
}

describe('useCanCall', () => {
  beforeEach(() => {
    globalPermissions = [];
    migrationScoped = [];
    tableLoaded = true;
    tableAvailable = true;
    userState = 'ready';
    migrationPermissionsLoading = false;
    migrationPermissionsFailed = false;
    migrationPermissionsHasData = true;
  });

  it('allows a public call and a callback with no permission at all', async () => {
    renderProbe([['healthcheck'], ['migrations.asyncTaskCallback']]);

    await waitFor(() => expect(answer('healthcheck')).toBe('true'));
    expect(answer('migrations.asyncTaskCallback')).toBe('true');
  });

  it('answers a global call from the caller’s platform permissions', async () => {
    globalPermissions = ['platform:engine.start'];

    renderProbe([['engines.startEngine'], ['migrations.delete']]);

    await waitFor(() => expect(answer('engines.startEngine')).toBe('true'));
    expect(answer('migrations.delete')).toBe('false');
  });

  it('answers a migration-scoped call from that migration’s permissions', async () => {
    migrationScoped = ['migration:details.edit'];

    renderProbe([['migrations.update']], 'mig-1');

    await waitFor(() => expect(answer('migrations.update')).toBe('true'));
  });

  it('refuses a migration-scoped call when no migration is in scope', async () => {
    // Without a migration there is nothing to be a member of, so the honest answer is
    // "not from here" rather than consulting the global set and guessing. The mock
    // answers `true` for this permission regardless of scope (see its comment), so only
    // `useCanCall`'s own guard can produce `false` here.
    migrationScoped = ['migration:details.edit'];

    await renderProbeWithTableSettled([['migrations.update']]);

    expect(answer('migrations.update')).toBe('false');
  });

  it('treats a filtered read as allowed, because it narrows rather than refuses', async () => {
    renderProbe([['tasks.list']], 'mig-1');

    await waitFor(() => expect(answer('tasks.list')).toBe('true'));
  });

  it('checks an engine task by its own name when given one', async () => {
    migrationScoped = ['mat-database:discovery'];

    renderProbe(
      [
        ['migrations.invoke', 'mat-database:discovery'],
        ['migrations.invoke', 'mat-database:assessment'],
      ],
      'mig-1',
    );

    // Both spans exist from the first render; wait for the table to arrive rather than
    // for the elements, or this asserts the pre-load answer.
    await waitFor(() =>
      expect(screen.getAllByTestId('migrations.invoke')[0].textContent).toBe(
        'true',
      ),
    );
    const [allowed, refused] = screen.getAllByTestId('migrations.invoke');
    expect(allowed.textContent).toBe('true');
    expect(refused.textContent).toBe('false');
  });

  it('refuses an unknown path rather than assuming it is open', async () => {
    // Every procedure has a policy entry, so an unknown path is a typo in a component —
    // and defaulting to allowed would turn that typo into an ungated control.
    globalPermissions = ['platform:*'];

    await renderProbeWithTableSettled([['migrations.noSuchProcedure']]);

    expect(answer('migrations.noSuchProcedure')).toBe('false');
  });

  it('refuses everything until the table has arrived', () => {
    // Otherwise a control would flash enabled and then disable itself.
    tableLoaded = false;
    globalPermissions = ['platform:engine.start'];

    renderProbe([['engines.startEngine'], ['healthcheck']]);

    expect(answer('engines.startEngine')).toBe('false');
    expect(answer('healthcheck')).toBe('false');
  });
});

/**
 * `useCanCall` answers `false` for three different reasons — loading, refused, and
 * unreadable — and a caller that *waits* on it has to tell them apart. Conflating the
 * last two is what the second review round of !435 caught: both reads are
 * `staleTime: Infinity`, so a failure never retries and anything waiting waits for the
 * rest of the session.
 */
describe('useCanCallState', () => {
  beforeEach(() => {
    globalPermissions = [];
    migrationScoped = [];
    tableLoaded = true;
    tableAvailable = true;
    userState = 'ready';
    migrationPermissionsLoading = false;
    migrationPermissionsFailed = false;
    migrationPermissionsHasData = true;
  });

  it('is ready once the table and the user have arrived', async () => {
    renderStateProbe();

    await waitFor(() => expect(state()).toBe('ready'));
  });

  it('is loading while the table is still in flight', () => {
    tableLoaded = false;

    renderStateProbe();

    expect(state()).toBe('loading');
  });

  it('is loading while the user is still in flight, even once the table has arrived', async () => {
    // The table is settled first, so `'loading'` here can only be the user — which is
    // the branch this test is named for.
    const { again } = await renderWithTableSettled();

    userState = 'loading';
    again();

    expect(state()).toBe('loading');
  });

  it('is loading while a migration’s own permissions are in flight, even once the table has arrived', async () => {
    const { again } = await renderWithTableSettled('mig-1');

    migrationPermissionsLoading = true;
    again();

    expect(state()).toBe('loading');
  });

  it('is unavailable — not loading — when the table cannot be read', async () => {
    // The bug: reported as `loading`, this leaves every waiting region spinning for
    // good, because the query never retries.
    tableAvailable = 'never';

    renderStateProbe();

    await waitFor(() => expect(state()).toBe('unavailable'));
  });

  it('is unavailable when the user cannot be read', async () => {
    // `UserProvider` builds its user from query data, so `null` means a failed read as
    // well as an in-flight one. An earlier version of this hook treated `null` as
    // "in flight" and documented a guarantee that did not exist.
    userState = 'unavailable';

    renderStateProbe();

    await waitFor(() => expect(state()).toBe('unavailable'));
  });

  it('is unavailable when a migration’s own permissions cannot be read', async () => {
    // The one that is easy to miss: this read's `isLoading` goes `false` on failure
    // exactly as it does on success, so without consulting its error state the answer
    // came out `'ready'` with `can` refusing everything — a refusal that looks genuine
    // and that nothing retries.
    migrationPermissionsFailed = true;
    migrationPermissionsHasData = false;

    renderStateProbe('mig-1');

    await waitFor(() => expect(state()).toBe('unavailable'));
  });

  it('ignores that failure itself when no migration is in scope', async () => {
    // Without a migration there is nothing that read could have answered, so its error
    // state says nothing and must not drag the whole answer down. The mock reports the
    // error regardless of `migrationId` (see its comment), so the only thing that can
    // keep this at 'ready' is the hook's own guard — delete that and this fails.
    migrationPermissionsFailed = true;
    migrationPermissionsHasData = false;

    renderStateProbe();

    await waitFor(() => expect(state()).toBe('ready'));
  });

  /**
   * TanStack Query keeps the previous `data` when a *refetch* fails, so a read can be in
   * the error state and still hold a perfectly good answer. Reading `isError` first threw
   * that answer away and reported `'unavailable'` — which makes `useReadGate` issue every
   * read, including ones the caller is known to be denied. A single blip on a query that
   * refetches on window focus was enough to undo the gate.
   *
   * `UserProvider` already resolves its own state data-first; these pin the same rule
   * here, so the two cannot drift apart again.
   */
  describe('a failed refetch that still has an answer', () => {
    it('stays ready when the policy table has cached data', async () => {
      const { queryClient } = await renderWithTableSettled();

      // A real failed refetch, not a rerender: the table is `staleTime: Infinity`, so
      // only an invalidation makes it go back to the network — and that is the path
      // that leaves `isError` set with the previous `data` still in place.
      tableAvailable = 'never';
      await queryClient.invalidateQueries({
        queryKey: ['system', 'actionPermissions'],
      });

      await waitFor(() =>
        expect(
          queryClient.getQueryState(['system', 'actionPermissions'])?.status,
        ).toBe('error'),
      );
      // Error *and* data: the gate can still answer, so it must not claim it cannot.
      expect(
        queryClient.getQueryData(['system', 'actionPermissions']),
      ).toBeDefined();
      expect(state()).toBe('ready');
    });

    it('stays ready when a migration’s permissions have cached data', async () => {
      const { again } = await renderWithTableSettled('mig-1');

      migrationPermissionsFailed = true;
      migrationPermissionsHasData = true;
      again();

      expect(state()).toBe('ready');
    });

    it('is unavailable only once the failure leaves nothing cached', async () => {
      const { again } = await renderWithTableSettled('mig-1');

      migrationPermissionsFailed = true;
      migrationPermissionsHasData = false;
      again();

      expect(state()).toBe('unavailable');
    });
  });

  it('prefers unavailable over loading when one read failed and another is pending', async () => {
    // No amount of further waiting produces an answer, so the caller must be told to
    // stop waiting rather than to keep going.
    tableAvailable = 'never';
    migrationPermissionsLoading = true;
    migrationPermissionsHasData = false;

    renderStateProbe('mig-1');

    await waitFor(() => expect(state()).toBe('unavailable'));
  });
});

/**
 * The end-to-end claim `useReadGate`'s docblock makes: when the permission answer cannot
 * be known, the read goes out and the endpoint decides. A region that skips the read
 * instead shows as empty with nothing to recover it.
 */
describe('useReadGate', () => {
  function GateProbe({
    migrationId,
    path,
  }: {
    migrationId?: string;
    path: string;
  }) {
    const gate = useReadGate(migrationId);
    return (
      <div>
        <span data-testid="shouldRead">{String(gate.shouldRead(path))}</span>
        <span data-testid="waiting">{String(gate.waiting)}</span>
      </div>
    );
  }

  function renderGate(path: string, migrationId?: string) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={queryClient}>
        <GateProbe migrationId={migrationId} path={path} />
      </QueryClientProvider>,
    );
  }

  const shouldRead = () => screen.getByTestId('shouldRead').textContent;
  const waiting = () => screen.getByTestId('waiting').textContent;

  beforeEach(() => {
    globalPermissions = [];
    migrationScoped = [];
    tableLoaded = true;
    tableAvailable = true;
    userState = 'ready';
    migrationPermissionsLoading = false;
    migrationPermissionsFailed = false;
    migrationPermissionsHasData = true;
  });

  it('reads when the caller is known to be allowed', async () => {
    migrationScoped = ['migration:details.edit'];

    renderGate('migrations.update', 'mig-1');

    await waitFor(() => expect(shouldRead()).toBe('true'));
    expect(waiting()).toBe('false');
  });

  it('does not read on a genuine refusal', async () => {
    migrationScoped = [];

    renderGate('migrations.update', 'mig-1');

    await waitFor(() => expect(waiting()).toBe('false'));
    expect(shouldRead()).toBe('false');
  });

  it('waits rather than refusing while the answer is in flight', () => {
    tableLoaded = false;

    renderGate('migrations.update', 'mig-1');

    expect(waiting()).toBe('true');
    expect(shouldRead()).toBe('false');
  });

  it('reads a migration-scoped path when that migration’s permissions cannot be read', async () => {
    // The gap this test exists for: `canCall` refuses every migration-scoped path when
    // the read behind it failed, so gating on it alone meant the request was never sent
    // and the region stayed hidden until a reload. There is nothing to predict a
    // refusal from here, so the endpoint has to be the one to answer.
    migrationPermissionsFailed = true;
    migrationPermissionsHasData = false;
    migrationScoped = [];

    renderGate('migrations.update', 'mig-1');

    await waitFor(() => expect(shouldRead()).toBe('true'));
    expect(waiting()).toBe('false');
  });

  it('reads when the policy table cannot be read', async () => {
    tableAvailable = 'never';

    renderGate('migrations.update', 'mig-1');

    await waitFor(() => expect(shouldRead()).toBe('true'));
  });
});
