/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { RoleTemplates } from './index';

/**
 * The Migration Role Templates page.
 *
 * Two things are worth pinning here beyond "it renders": that every control asks the
 * backend by **procedure path** rather than by permission string (so a viewer sees the
 * templates and cannot change them), and that the two rules the feature depends on are
 * visible in the UI — exactly one default, and the default cannot be deleted.
 */

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) =>
      vars ? `${key}:${Object.values(vars).join(',')}` : key,
  }),
}));

let allowedCalls: string[] = [];
vi.mock('../../hooks/useCanCall', () => ({
  useCanCall: () => (path: string) => allowedCalls.includes(path),
}));

const calls: { path: string; input: unknown }[] = [];

const templates = () => [
  {
    id: 'tpl-standard',
    name: 'Standard',
    description: 'The usual split',
    isDefault: true,
    updatedAt: '2026-09-29T00:00:00.000Z',
    roles: [
      {
        id: 'role-reviewer',
        name: 'Reviewer',
        description: 'Reads and comments',
        permissions: ['migration:details.view', 'migration:note.view'],
      },
    ],
  },
  {
    id: 'tpl-lean',
    name: 'Lean',
    description: null,
    isDefault: false,
    updatedAt: '2026-09-29T00:00:00.000Z',
    roles: [],
  },
];

const mutation = (path: string) => ({
  mutationOptions: () => ({
    mutationFn: async (input: unknown) => {
      calls.push({ path, input });
      return { changed: true };
    },
  }),
});

vi.mock('../../hooks/useBackend', () => ({
  useBackend: () => ({
    roleTemplates: {
      list: {
        queryKey: () => ['roleTemplates', 'list'],
        queryOptions: () => ({
          queryKey: ['roleTemplates', 'list'],
          queryFn: () => ({ templates: templates() }),
        }),
      },
      listPermissionChoices: {
        queryOptions: () => ({
          queryKey: ['roleTemplates', 'choices'],
          queryFn: () => ({
            permissions: [
              {
                key: 'migration:details.view',
                kind: 'migration',
                description: 'See this migration',
                custom: false,
              },
              {
                key: 'mat-database:discovery',
                kind: 'engineTask',
                description: 'Discover inventory',
                custom: false,
              },
            ],
          }),
        }),
      },
      create: mutation('create'),
      rename: mutation('rename'),
      duplicate: mutation('duplicate'),
      delete: mutation('delete'),
      setDefault: mutation('setDefault'),
      createRole: mutation('createRole'),
      updateRole: mutation('updateRole'),
      setRolePermissions: mutation('setRolePermissions'),
      deleteRole: mutation('deleteRole'),
    },
  }),
}));

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RoleTemplates />
    </QueryClientProvider>,
  );
}

const ALL = ['roleTemplates.create'];

/** Cloudscape disables a plain button with the attribute and a link with aria. */
const isOff = (button: HTMLElement) =>
  button.hasAttribute('disabled') ||
  button.getAttribute('aria-disabled') === 'true';

/** The dialog that is actually open — every Modal stays mounted. */
const dialog = () => within(screen.getByRole('dialog'));

beforeEach(() => {
  calls.length = 0;
  allowedCalls = [...ALL];
});

describe('RoleTemplates', () => {
  it('lists the templates, marks the default, and shows the roles of the selected one', async () => {
    renderPage();

    await waitFor(() => expect(screen.getByText('Standard')).toBeDefined());
    expect(screen.getByText('Lean')).toBeDefined();
    expect(screen.getByText('templates.defaultBadge')).toBeDefined();

    // The default is selected on arrival, so the lower table has content without a
    // click, and its permissions are listed one per badge.
    expect(screen.getByText('Reviewer')).toBeDefined();
    expect(screen.getByText('migration:details.view')).toBeDefined();
    expect(screen.getByText('migration:note.view')).toBeDefined();
  });

  it('offers the roles of whichever template is selected', async () => {
    const user = userEvent.setup();
    renderPage();

    await waitFor(() => expect(screen.getByText('Reviewer')).toBeDefined());
    // Selecting the empty template swaps the lower table for its empty state.
    await user.click(screen.getByLabelText('Lean'));

    await waitFor(() => expect(screen.getByText('roles.empty')).toBeDefined());
    expect(screen.queryByText('Reviewer')).toBeNull();
  });

  it('creates a template through the dialog', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(
      (await screen.findAllByRole('button', { name: 'templates.create' }))[0],
    );
    await user.type(dialog().getByLabelText('templates.nameLabel'), 'Lean two');
    await user.click(
      dialog().getByRole('button', { name: 'templates.create' }),
    );

    await waitFor(() =>
      expect(calls).toEqual([
        { path: 'create', input: { name: 'Lean two', description: undefined } },
      ]),
    );
  });

  it('duplicates a template under a suggested name', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(
      (
        await screen.findAllByRole('button', { name: 'templates.duplicate' })
      )[0],
    );
    // Pre-filled with "<name> (copy)", so a curator can accept it and move on.
    expect(dialog().getByLabelText('templates.nameLabel')).toHaveValue(
      'templates.copyName:Standard',
    );
    await user.click(
      dialog().getByRole('button', { name: 'templates.duplicate' }),
    );

    await waitFor(() =>
      expect(calls).toEqual([
        {
          path: 'duplicate',
          input: {
            templateId: 'tpl-standard',
            name: 'templates.copyName:Standard',
          },
        },
      ]),
    );
  });

  it('will not delete or re-default the default while another template exists', async () => {
    // The create-migration form preselects it; the backend refuses too, and this
    // says so before the round trip. (Deleting the *last* template is allowed — that
    // is the reset path — but there are two here.)
    renderPage();

    await waitFor(() => expect(screen.getByText('Standard')).toBeDefined());
    const rows = screen.getAllByRole('row');
    const defaultRow = rows.find((row) =>
      row.textContent?.includes('templates.defaultBadge'),
    )!;

    for (const name of ['templates.delete', 'templates.makeDefault']) {
      const button = Array.from(defaultRow.querySelectorAll('button')).find(
        (candidate) => candidate.textContent?.trim() === name,
      );
      expect(button, name).toBeDefined();
      expect(isOff(button!), name).toBe(true);
    }
  });

  it('makes another template the default', async () => {
    const user = userEvent.setup();
    renderPage();

    await waitFor(() => expect(screen.getByText('Lean')).toBeDefined());
    await user.click(
      screen.getAllByRole('button', { name: 'templates.makeDefault' })[1],
    );

    await waitFor(() =>
      expect(calls).toEqual([
        { path: 'setDefault', input: { templateId: 'tpl-lean' } },
      ]),
    );
  });

  it('edits a role’s permissions against the selected template', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'roles.editPermissions' }),
    );
    await user.click(dialog().getByRole('button', { name: 'save' }));

    await waitFor(() =>
      expect(calls).toEqual([
        {
          path: 'setRolePermissions',
          input: {
            templateId: 'tpl-standard',
            roleId: 'role-reviewer',
            // Unchanged: the dialog opens with what the role already grants.
            permissions: ['migration:details.view', 'migration:note.view'],
          },
        },
      ]),
    );
  });

  it('shows a viewer the templates with every control disabled', async () => {
    // `platform:roleTemplate.view` without `.manage`: the page is readable, and
    // nothing on it can be changed. Gated by procedure path, so this cannot drift
    // from what the endpoints allow.
    allowedCalls = [];
    renderPage();

    await waitFor(() => expect(screen.getByText('Standard')).toBeDefined());
    expect(screen.getByText('Reviewer')).toBeDefined();

    for (const name of [
      'templates.create',
      'templates.rename',
      'templates.duplicate',
      'templates.delete',
      'templates.makeDefault',
      'roles.create',
      'roles.editPermissions',
      'roles.delete',
    ]) {
      for (const button of screen.queryAllByRole('button', { name })) {
        expect(isOff(button), name).toBe(true);
      }
    }
  });
});
