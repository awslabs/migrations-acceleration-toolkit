/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { SystemRoles } from './index';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// Which calls the caller may make, per test — the component asks by path now.
let allowedCalls: string[] = [];
vi.mock('../../hooks/useCanCall', () => ({
  useCanCall: () => (path: string) => allowedCalls.includes(path),
}));

const assignSpy = vi.fn();
const revokeSpy = vi.fn();
const setPermissionsSpy = vi.fn();
// Records that a query was even asked for, so a test can assert a call the caller
// may not make is never made.
const requested: string[] = [];

const roles = [
  {
    id: 'role-users',
    name: 'Users',
    description: 'Every signed-in user holds this role',
    source: 'platform' as const,
    templateKey: 'users',
    permissions: [
      'platform:migration.create',
      'platform:migration.start',
      'platform:workflow.choose',
    ],
    universal: true,
    baselinePermissions: [
      'platform:migration.create',
      'platform:migration.start',
      'platform:workflow.choose',
    ],
  },
  {
    id: 'role-admin',
    name: 'System Admin',
    description: 'Super user',
    source: 'platform' as const,
    templateKey: 'system-admin',
    permissions: ['platform:*'],
  },
];

const members = {
  members: [
    {
      userId: 'alice',
      email: 'alice@example.com',
      roles: [{ id: 'role-admin', name: 'System Admin' }],
    },
  ],
  groupMappings: [
    { groupName: 'mat-admins', roleId: 'role-admin', roleName: 'System Admin' },
  ],
};

vi.mock('../../hooks/useBackend', () => ({
  useBackend: () => ({
    permissions: {
      listSystemRoles: {
        queryOptions: () => ({
          queryKey: ['listSystemRoles'],
          queryFn: () => {
            requested.push('listSystemRoles');
            return { roles };
          },
        }),
      },
      listSystemRoleMembers: {
        queryKey: () => ['listSystemRoleMembers'],
        queryOptions: () => ({
          queryKey: ['listSystemRoleMembers'],
          queryFn: () => {
            requested.push('listSystemRoleMembers');
            return members;
          },
        }),
      },
      listSystemUsers: {
        queryOptions: () => ({
          queryKey: ['listSystemUsers'],
          queryFn: () => {
            requested.push('listSystemUsers');
            return {
              users: [
                {
                  userId: 'bob',
                  email: 'bob@example.com',
                  seen: false,
                  lastSeenAt: null,
                },
              ],
              complete: true,
            };
          },
        }),
      },
      assignSystemRole: {
        mutationOptions: () => ({ mutationFn: assignSpy }),
      },
      revokeSystemRole: {
        mutationOptions: () => ({ mutationFn: revokeSpy }),
      },
      setSystemRolePermissions: {
        mutationOptions: () => ({ mutationFn: setPermissionsSpy }),
      },
      listGlobalPermissionChoices: {
        queryOptions: () => ({
          queryKey: ['listGlobalPermissionChoices'],
          queryFn: () => {
            requested.push('listGlobalPermissionChoices');
            return {
              permissions: [
                {
                  key: 'platform:migration.create',
                  kind: 'global',
                  description: 'Create a migration',
                  custom: false,
                },
                {
                  key: 'platform:engine.view',
                  kind: 'global',
                  description: 'View engines',
                  custom: false,
                },
              ],
            };
          },
        }),
      },
    },
  }),
}));

function renderRoles() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <SystemRoles />
    </QueryClientProvider>,
  );
}

describe('SystemRoles', () => {
  beforeEach(() => {
    requested.length = 0;
    assignSpy.mockReset();
    revokeSpy.mockReset();
    setPermissionsSpy.mockReset();
  });

  it('shows the roles and their permissions', async () => {
    allowedCalls = ['permissions.listSystemRoles'];

    renderRoles();

    await waitFor(() => expect(screen.getByText('System Admin')).toBeDefined());
    expect(screen.getByText('platform:*')).toBeDefined();
  });

  it('does not read membership without platform:role.assign', async () => {
    // Gating a control is only worth anything if it also stops the call: asking for
    // the members list would just be refused.
    allowedCalls = ['permissions.listSystemRoles'];

    renderRoles();

    await waitFor(() => expect(screen.getByText('System Admin')).toBeDefined());
    expect(requested).toContain('listSystemRoles');
    expect(requested).not.toContain('listSystemRoleMembers');
    expect(screen.queryByText('systemRoles.grant')).toBeNull();
  });

  it('lets an assigner grant and revoke, and names the group mappings', async () => {
    allowedCalls = [
      'permissions.listSystemRoles',
      'permissions.assignSystemRole',
    ];

    renderRoles();

    await waitFor(() =>
      expect(screen.getByText('alice@example.com')).toBeDefined(),
    );
    expect(requested).toContain('listSystemRoleMembers');
    // The mapping is stated, not folded into the member rows: who is in the group
    // is not known here.
    expect(screen.getByText('systemRoles.groupMapping')).toBeDefined();

    await userEvent.click(screen.getByText('systemRoles.revoke'));
    expect(revokeSpy.mock.calls[0][0]).toEqual({
      roleId: 'role-admin',
      userId: 'alice',
    });
  });

  it('does not offer to grant until both a role and a user are chosen', async () => {
    allowedCalls = [
      'permissions.listSystemRoles',
      'permissions.assignSystemRole',
    ];

    renderRoles();

    const grant = await screen.findByText('systemRoles.grant');
    await userEvent.click(grant);

    expect(assignSpy).not.toHaveBeenCalled();
  });

  it('shows the Users role as held by everyone, with no count', async () => {
    // Requirement 1: everyone holds it. There are no assignments to count, so a number
    // would be a lie — and the membership controls below do not offer it at all.
    allowedCalls = [
      'permissions.listSystemRoles',
      'permissions.assignSystemRole',
    ];

    renderRoles();

    await waitFor(() => expect(screen.getByText('Users')).toBeDefined());
    expect(screen.getByText('systemRoles.everyone')).toBeDefined();
  });

  it('does not offer the Users role in the grant dropdown', async () => {
    allowedCalls = [
      'permissions.listSystemRoles',
      'permissions.assignSystemRole',
    ];
    const user = userEvent.setup();

    renderRoles();

    await waitFor(() => expect(screen.getByText('Users')).toBeDefined());
    await user.click(screen.getByText('systemRoles.selectRole'));
    // The other role is offered; the one everyone already holds is not.
    expect(screen.getAllByText('System Admin').length).toBeGreaterThan(0);
    const options = screen.getAllByRole('option').map((o) => o.textContent);
    expect(options.some((text) => text?.includes('Users'))).toBe(false);
  });

  it('offers to edit only the role that declares a baseline', async () => {
    allowedCalls = [
      'permissions.listSystemRoles',
      'permissions.setSystemRolePermissions',
    ];

    renderRoles();

    await waitFor(() => expect(screen.getByText('Users')).toBeDefined());
    // One edit control, for Users; System Admin says why it has none.
    expect(
      screen.getAllByRole('button', { name: 'systemRoles.editPermissions' }),
    ).toHaveLength(1);
    expect(screen.getByText('systemRoles.codeOwned')).toBeDefined();
  });

  it('does not offer the baseline for removal, and sends it with whatever is added', async () => {
    // Requirement 4: extra permissions can be added, the baseline cannot be taken away.
    // It is kept out of the editable control rather than shown with a dismiss button that
    // would put it straight back.
    allowedCalls = [
      'permissions.listSystemRoles',
      'permissions.setSystemRolePermissions',
    ];
    const user = userEvent.setup();

    renderRoles();

    await user.click(
      await screen.findByRole('button', {
        name: 'systemRoles.editPermissions',
      }),
    );
    await user.click(screen.getByText('systemRoles.permissionsPlaceholder'));
    const offered = screen
      .getAllByRole('option')
      .map((option) => option.textContent ?? '');
    expect(offered.some((text) => text.includes('platform:engine.view'))).toBe(
      true,
    );
    expect(
      offered.some((text) => text.includes('platform:migration.create')),
      'a baseline permission must not be offered as removable',
    ).toBe(false);

    await user.click(
      screen
        .getAllByRole('option')
        .find((option) =>
          option.textContent?.includes('platform:engine.view'),
        )!,
    );
    await user.click(screen.getByRole('button', { name: 'systemRoles.save' }));

    await waitFor(() => expect(setPermissionsSpy).toHaveBeenCalled());
    const sent = setPermissionsSpy.mock.calls[0][0];
    expect(sent.roleId).toBe('role-users');
    // The baseline travels with the addition, so the backend sees a complete set.
    expect([...sent.permissions].sort()).toStrictEqual([
      'platform:engine.view',
      'platform:migration.create',
      'platform:migration.start',
      'platform:workflow.choose',
    ]);
  });

  it('shows the edit control disabled without platform:role.manage', async () => {
    allowedCalls = ['permissions.listSystemRoles'];

    renderRoles();

    await waitFor(() => expect(screen.getByText('Users')).toBeDefined());
    const button = screen.getByRole('button', {
      name: 'systemRoles.editPermissions',
    });
    expect(
      button.hasAttribute('disabled') ||
        button.getAttribute('aria-disabled') === 'true',
    ).toBe(true);
    expect(requested).not.toContain('listGlobalPermissionChoices');
  });
});
