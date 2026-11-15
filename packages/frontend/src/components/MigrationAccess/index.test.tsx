/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { MigrationAccess } from './index';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    // Interpolating values are appended so a test can tell "remove from Reviewer"
    // from "remove from Migration Admin".
    t: (key: string, vars?: Record<string, unknown>) =>
      vars ? `${key}:${Object.values(vars).join(',')}` : key,
  }),
}));

// Which calls the caller may make *in this migration*, per test. The component asks by
// procedure path now, so a gate cannot drift from what the endpoint checks.
let allowedCalls: string[] = [];
vi.mock('../../hooks/useCanCall', () => ({
  useCanCall: () => (path: string) => allowedCalls.includes(path),
}));

const requested: string[] = [];
const deleteSpy = vi.fn();
const revokeSpy = vi.fn();

const query = (name: string, result: unknown) => ({
  queryKey: [name],
  queryFn: () => {
    requested.push(name);
    return result;
  },
});

vi.mock('../../hooks/useBackend', () => ({
  useBackend: () => ({
    permissions: {
      listMigrationRoles: {
        queryKey: () => ['listMigrationRoles'],
        queryOptions: () =>
          query('listMigrationRoles', {
            roles: [
              {
                id: 'role-admin',
                name: 'Migration Admin',
                description: null,
                source: 'platform',
                templateKey: 'migration-admin',
                permissions: ['migration:*'],
              },
              {
                id: 'role-reviewer',
                name: 'Reviewer',
                // Rewritten in this migration, so the purpose column must show this
                // rather than the seeded wording's translation.
                description: 'Reviews the data checks for this migration',
                source: 'custom',
                templateKey: null,
                permissions: ['migration:details.view', 'migration:note.view'],
              },
            ],
          }),
      },
      listMigrationMembers: {
        queryKey: () => ['listMigrationMembers'],
        queryOptions: () =>
          query('listMigrationMembers', {
            members: [
              {
                userId: 'owner-user',
                email: null,
                owner: true,
                roles: [],
              },
              {
                userId: 'reviewer-user',
                email: 'rev@example.com',
                owner: false,
                roles: [{ id: 'role-reviewer', name: 'Reviewer' }],
              },
            ],
          }),
      },
      listUsers: {
        queryOptions: () => query('listUsers', { users: [], complete: true }),
      },
      listPermissionChoices: {
        queryOptions: () =>
          query('listPermissionChoices', {
            permissions: [
              {
                key: 'migration:details.view',
                kind: 'migration',
                description: 'See this migration',
                custom: false,
              },
            ],
          }),
      },
      createMigrationRole: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
      setMigrationRolePermissions: {
        mutationOptions: () => ({ mutationFn: vi.fn() }),
      },
      deleteMigrationRole: {
        mutationOptions: () => ({ mutationFn: deleteSpy }),
      },
      assignMigrationRole: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
      revokeMigrationRole: {
        mutationOptions: () => ({ mutationFn: revokeSpy }),
      },
    },
  }),
}));

function renderAccess() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MigrationAccess migrationId="mig-1" />
    </QueryClientProvider>,
  );
}

describe('MigrationAccess', () => {
  beforeEach(() => {
    requested.length = 0;
    deleteSpy.mockReset();
    revokeSpy.mockReset();
  });

  it('explains itself to a caller who administers neither half', () => {
    // Reaching this component without either permission should read as a boundary,
    // not as an empty page — and it must not fetch anything.
    allowedCalls = ['migrations.getMigration'];

    renderAccess();

    expect(screen.getByText('access.noPermission')).toBeDefined();
    expect(requested).toEqual([]);
  });

  it('shows roles to a role manager without reading the members list', async () => {
    allowedCalls = ['permissions.listMigrationRoles'];

    renderAccess();

    await waitFor(() => expect(screen.getByText('Reviewer')).toBeDefined());
    expect(requested).toContain('listMigrationRoles');
    expect(requested).not.toContain('listMigrationMembers');
  });

  it('shows members to an assigner without reading the role definitions', async () => {
    // The same split the backend makes: `.assign` is who holds a role, `.manage` is
    // what the role is.
    allowedCalls = ['permissions.assignMigrationRole'];

    renderAccess();

    await waitFor(() =>
      expect(screen.getByText('rev@example.com')).toBeDefined(),
    );
    expect(requested).toContain('listMigrationMembers');
    expect(requested).not.toContain('listMigrationRoles');
  });

  it('marks the owner and says why they need no role (R3)', async () => {
    allowedCalls = ['permissions.assignMigrationRole'];

    renderAccess();

    await waitFor(() => expect(screen.getByText('owner-user')).toBeDefined());
    expect(screen.getByText('access.members.owner')).toBeDefined();
    expect(screen.getByText('access.members.noRoles')).toBeDefined();
    expect(screen.getByText('access.members.ownerNote')).toBeDefined();
  });

  it('revokes the role that was clicked, not the member as a whole', async () => {
    allowedCalls = ['permissions.assignMigrationRole'];

    renderAccess();

    const revoke = await screen.findByText('access.members.revoke:Reviewer');
    await userEvent.click(revoke);

    expect(revokeSpy.mock.calls[0][0]).toEqual({
      migrationId: 'mig-1',
      roleId: 'role-reviewer',
      userId: 'reviewer-user',
    });
  });

  it('lists a role’s permissions one by one rather than as a joined line', async () => {
    // Wiring for PermissionList: with `join(', ')` the cell was a single text node, so a
    // role with two permissions could not be found by either name on its own — which is
    // also why the column grew wider than the window.
    allowedCalls = ['permissions.listMigrationRoles'];

    renderAccess();

    await waitFor(() => expect(screen.getByText('Reviewer')).toBeDefined());
    expect(screen.getByText('migration:details.view')).toBeDefined();
    expect(screen.getByText('migration:note.view')).toBeDefined();
    expect(
      screen.queryByText('migration:details.view, migration:note.view'),
    ).toBeNull();
  });

  it('gives every role a purpose column, as the other two role tables do', async () => {
    // The Access tab listed a role's name and permissions but never what it was for,
    // while the system roles and role templates tables both have a "Purpose" column —
    // so the same role read as a different kind of thing depending on where you saw it.
    allowedCalls = ['permissions.listMigrationRoles'];

    renderAccess();

    await waitFor(() =>
      expect(screen.getByText('Migration Admin')).toBeDefined(),
    );
    expect(screen.getByText('access.roles.columns.description')).toBeDefined();
    // The role the operator rewrote keeps its own wording.
    expect(
      screen.getByText('Reviews the data checks for this migration'),
    ).toBeDefined();
    // Migration Admin is code-owned, so its purpose is looked up rather than read
    // from the row — `predefined-copy.test.ts` pins what that resolves to.
    expect(
      screen.getByText(/predefined\.rolePurpose\.migration-admin/),
    ).toBeDefined();
  });

  it('offers no edit or delete on a predefined role', async () => {
    // They are reconciled from code on every boot, so an edit would not survive
    // one; the control is disabled rather than absent.
    allowedCalls = ['permissions.listMigrationRoles'];

    renderAccess();

    await waitFor(() =>
      expect(screen.getByText('Migration Admin')).toBeDefined(),
    );
    const deletes = screen.getAllByText('access.roles.delete');
    // Two rows: the predefined role's button is disabled, the custom one's is not.
    await userEvent.click(deletes[0]);
    expect(deleteSpy).not.toHaveBeenCalled();

    await userEvent.click(deletes[1]);
    expect(deleteSpy.mock.calls[0][0]).toEqual({
      migrationId: 'mig-1',
      roleId: 'role-reviewer',
    });
  });
});
