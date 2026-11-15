/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import '@testing-library/jest-dom/vitest';
// Initialises the shared i18n instance as a side effect, so the page renders
// real labels instead of raw translation keys.
import '../../i18n/config';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { Route as CreateRoute } from './create';

const mockStart = vi.fn();

// A workflow with input parameters and one without, so the Migration settings
// container can be asserted both ways.
const withParams = {
  workflowId: 'wf-params',
  name: 'With Params',
  // Two versions, so the Version dropdown has something to choose between
  version: '2.1.0',
  versions: [
    { version: '2.1.0', isLatest: true },
    { version: '1.0.0', isLatest: false },
  ],
  description: 'Adds two numbers together',
  inputSchema: {
    type: 'object',
    properties: { x: { type: 'number' } },
  },
};

// Two templates, the second of which is the default — so "the default is
// preselected" is a real assertion rather than "the only one is selected".
let roleTemplates = [
  {
    id: 'tpl-lean',
    name: 'Lean',
    description: 'Just an operator',
    isDefault: false,
    roleCount: 1,
  },
  {
    id: 'tpl-standard',
    name: 'Standard',
    description: 'The usual split of work',
    isDefault: true,
    roleCount: 3,
  },
];

const withoutParams = {
  workflowId: 'wf-plain',
  name: 'Plain Workflow',
  version: '1.0.0',
  versions: [{ version: '1.0.0', isLatest: true }],
  inputSchema: undefined,
};

// The route is gated on platform:migration.create (a form whose reads the caller
// would also be refused is worse than a clear refusal). These tests are about the
// form, so the caller holds it; RequirePermission's own tests cover the refusal.
vi.mock('../../components/UserProvider', () => ({
  useCurrentUser: () => ({
    name: 'creator',
    claims: {},
    groups: [],
    systemRoles: ['Migration Manager'],
    permissions: ['platform:migration.create'],
    can: (permission: string) => permission === 'platform:migration.create',
  }),
  useCan: (permission: string) => permission === 'platform:migration.create',
}));

vi.mock('../../components/JsonSchemaForm/index.js', () => ({
  JsonSchemaForm: () => <div data-testid="json-schema-form" />,
}));

vi.mock('../../hooks/useBackend', () => ({
  useBackend: () => ({
    workflows: {
      list: {
        queryOptions: () => ({
          queryKey: ['workflows', 'list'],
          queryFn: () => ({
            workflows: [withParams, withoutParams].map((w) => ({
              workflowId: w.workflowId,
              name: w.name,
              version: w.version,
            })),
          }),
        }),
      },
      get: {
        queryOptions: ({ workflowId }: { workflowId: string }) => ({
          queryKey: ['workflows', 'get', workflowId],
          queryFn: () => {
            const workflow = [withParams, withoutParams].find(
              (w) => w.workflowId === workflowId,
            );
            return {
              versions: workflow?.versions ?? [],
              version: workflow,
            };
          },
        }),
      },
    },
    migrations: {
      start: {
        mutationOptions: () => ({
          mutationFn: async (input: unknown) => {
            mockStart(input);
            return { migrationId: 'mig-new' };
          },
        }),
      },
    },
    roleTemplates: {
      listChoices: {
        queryOptions: () => ({
          queryKey: ['roleTemplates', 'listChoices'],
          queryFn: () => ({ templates: roleTemplates }),
        }),
      },
    },
  }),
}));

function renderPage() {
  const rootRoute = createRootRoute();
  const route = CreateRoute.update({
    id: '/migrations/create',
    path: '/migrations/create',
    getParentRoute: () => rootRoute,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  const router = createRouter({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    routeTree: rootRoute.addChildren([route] as any),
    history: createMemoryHistory({ initialEntries: ['/migrations/create'] }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <RouterProvider router={router as any} />
    </QueryClientProvider>,
  );
}

/** Pick an option out of a Cloudscape Select by its visible label. */
async function selectWorkflow(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByText('Select a workflow'));
}

describe('Create migration page', () => {
  beforeEach(() => {
    mockStart.mockClear();
    roleTemplates = [
      {
        id: 'tpl-lean',
        name: 'Lean',
        description: 'Just an operator',
        isDefault: false,
        roleCount: 1,
      },
      {
        id: 'tpl-standard',
        name: 'Standard',
        description: 'The usual split of work',
        isDefault: true,
        roleCount: 3,
      },
    ];
  });

  it('renders the workflow selection and migration details containers', async () => {
    renderPage();

    expect(
      await screen.findByRole('heading', { name: 'Enter migration details' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Create a new migration with the following details'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Select a migration workflow' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('What is the nature of your migration'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Migration details' }),
    ).toBeInTheDocument();
    // Version is a dropdown, disabled until a workflow is selected; the
    // description is a display field with a placeholder
    expect(screen.getByText('Select a version')).toBeInTheDocument();
    expect(
      screen.getByText('Select a workflow to see its description.'),
    ).toBeInTheDocument();
    // No workflow selected yet, so there are no settings to configure
    expect(screen.queryByText('Migration settings')).not.toBeInTheDocument();
  });

  it('prefills the migration name and rejects an empty one', async () => {
    const user = userEvent.setup();
    renderPage();

    const name = await screen.findByLabelText('Migration name');
    await waitFor(() =>
      expect((name as HTMLInputElement).value).toMatch(/^Migration - \d{4}-/),
    );

    await user.clear(name);
    await user.click(screen.getByRole('button', { name: 'Create migration' }));

    expect(
      await screen.findByText('Enter a name for this migration.'),
    ).toBeInTheDocument();
    expect(mockStart).not.toHaveBeenCalled();
  });

  it('shows the version, description and settings section for a workflow with input parameters', async () => {
    const user = userEvent.setup();
    renderPage();

    await selectWorkflow(user);
    // Each workflow option advertises its latest version as the subtitle
    expect(
      await screen.findByText('Latest version: 2.1.0'),
    ).toBeInTheDocument();
    await user.click(await screen.findByText('With Params'));

    // The Version dropdown defaults to the workflow's latest version
    expect(await screen.findByText('v2.1.0 (latest)')).toBeInTheDocument();
    expect(
      await screen.findByText('Adds two numbers together'),
    ).toBeInTheDocument();
    // The settings section lives inside the workflow selection container, with
    // its former banner text as the section description
    const settings = await screen.findByText('Migration settings');
    expect(settings).toBeInTheDocument();
    expect(
      screen.getByText(
        'Configure the migration settings for this workflow. All required fields must be filled.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId('json-schema-form')).toBeInTheDocument();
    // The workflow details pane was removed from this page
    expect(screen.queryByText('Workflow details')).not.toBeInTheDocument();
  });

  it('lets the user pick a non-latest version', async () => {
    const user = userEvent.setup();
    renderPage();

    await selectWorkflow(user);
    await user.click(await screen.findByText('With Params'));
    await user.click(await screen.findByText('v2.1.0 (latest)'));
    await user.click(await screen.findByText('v1.0.0'));

    await user.click(screen.getByRole('button', { name: 'Create migration' }));

    await waitFor(() =>
      expect(mockStart).toHaveBeenCalledWith(
        expect.objectContaining({ workflowId: 'wf-params', version: '1.0.0' }),
      ),
    );
  });

  it('hides the settings section for a workflow without input parameters', async () => {
    const user = userEvent.setup();
    renderPage();

    await selectWorkflow(user);
    await user.click(await screen.findByText('Plain Workflow'));

    expect(
      await screen.findByText('This workflow does not have a description.'),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('Migration settings')).not.toBeInTheDocument(),
    );
  });

  it('submits the migration name and description', async () => {
    const user = userEvent.setup();
    renderPage();

    await selectWorkflow(user);
    await user.click(await screen.findByText('Plain Workflow'));

    const name = await screen.findByLabelText('Migration name');
    await user.clear(name);
    await user.type(name, 'My migration');
    await user.type(
      screen.getByLabelText('Migration description'),
      'Why we are migrating',
    );
    await user.click(screen.getByRole('button', { name: 'Create migration' }));

    await waitFor(() =>
      expect(mockStart).toHaveBeenCalledWith(
        expect.objectContaining({
          workflowId: 'wf-plain',
          // Defaulted by the Version dropdown to the latest version
          version: '1.0.0',
          name: 'My migration',
          description: 'Why we are migrating',
        }),
      ),
    );
  });

  it('preselects the default role template and submits it', async () => {
    const user = userEvent.setup();
    renderPage();

    // Marked as the default in the dropdown, so the creator can see why it is the
    // one chosen for them.
    expect(await screen.findByText('Standard (default)')).toBeInTheDocument();

    await selectWorkflow(user);
    await user.click(await screen.findByText('Plain Workflow'));
    await user.click(screen.getByRole('button', { name: 'Create migration' }));

    await waitFor(() =>
      expect(mockStart).toHaveBeenCalledWith(
        expect.objectContaining({ roleTemplateId: 'tpl-standard' }),
      ),
    );
  });

  it('lets the creator choose a different template', async () => {
    // Requirement 6: the default is a starting point, not a constraint.
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByText('Standard (default)'));
    await user.click(await screen.findByText('Lean'));

    await selectWorkflow(user);
    await user.click(await screen.findByText('Plain Workflow'));
    await user.click(screen.getByRole('button', { name: 'Create migration' }));

    await waitFor(() =>
      expect(mockStart).toHaveBeenCalledWith(
        expect.objectContaining({ roleTemplateId: 'tpl-lean' }),
      ),
    );
  });

  it('submits no template when the installation has none, rather than guessing', async () => {
    // The backend then falls back to the default — and if there is none, to the
    // migration's own roles, which is what every migration had before templates.
    roleTemplates = [];
    const user = userEvent.setup();
    renderPage();

    await selectWorkflow(user);
    await user.click(await screen.findByText('Plain Workflow'));
    await user.click(screen.getByRole('button', { name: 'Create migration' }));

    await waitFor(() => expect(mockStart).toHaveBeenCalled());
    expect(mockStart.mock.calls[0][0]).toMatchObject({
      roleTemplateId: undefined,
    });
  });
});
