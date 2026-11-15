/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import '@testing-library/jest-dom/vitest';
// Initialises the shared i18n instance as a side effect, so the page renders
// real labels ("Search engines", "Name", ...) instead of raw translation keys.
import '../i18n/config';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@cloudscape-design/components/i18n';
import cloudscapeMessages from '@cloudscape-design/components/i18n/messages/all.en';

import { Route } from './engines.index';
import { userEvent } from '@testing-library/user-event';

// Mock the useBackend hook
const mockListEngines = vi.fn();
const mockListDockerImages = vi.fn();
// The route is gated on platform:engine.view (R12). These tests are about the page's
// content, so the caller holds it; RequirePermission's own tests cover refusal.
// These tests are about the component's own behaviour, so the caller may make every
// call; gating itself is covered by useCanCall's tests and by the specs that vary it.
vi.mock('../hooks/useCanCall', () => ({
  useCanCall: () => () => true,
}));

vi.mock('../components/UserProvider', () => ({
  useCurrentUser: () => ({
    name: 'admin',
    claims: {},
    groups: [],
    systemRoles: ['System Admin'],
    permissions: ['platform:engine.view'],
    can: (permission: string) => permission.startsWith('platform:engine.'),
  }),
}));

vi.mock('../hooks/useBackend', () => ({
  // The page subscribes to engine progress over the raw client; a no-op
  // subscription is enough for the list to render.
  useBackendClient: () => ({
    engines: {
      onEngineProgress: {
        subscribe: () => ({ unsubscribe: () => {} }),
      },
    },
  }),
  useBackend: () => ({
    engines: {
      listEngines: {
        queryOptions: () => ({
          queryKey: ['engines', 'list'],
          queryFn: mockListEngines,
        }),
        // Read when an action invalidates the list.
        queryKey: () => ['engines', 'list'],
      },
      registerEngine: {
        mutationOptions: () => ({
          mutationKey: ['engines', 'register'],
          mutationFn: vi.fn(),
        }),
      },
      startEngine: {
        mutationOptions: () => ({
          mutationKey: ['engines', 'start'],
          mutationFn: vi.fn(),
        }),
      },
      stopEngine: {
        mutationOptions: () => ({
          mutationKey: ['engines', 'stop'],
          mutationFn: vi.fn(),
        }),
      },
      reloadEngine: {
        mutationOptions: () => ({
          mutationKey: ['engines', 'reload'],
          mutationFn: vi.fn(),
        }),
      },
      changeEngineVersion: {
        mutationOptions: () => ({
          mutationKey: ['engines', 'changeVersion'],
          mutationFn: vi.fn(),
        }),
      },
      deleteEngine: {
        mutationOptions: () => ({
          mutationKey: ['engines', 'delete'],
          mutationFn: vi.fn(),
        }),
      },
    },
    dockerImages: {
      list: {
        queryOptions: () => ({
          queryKey: ['dockerImages', 'list'],
          queryFn: mockListDockerImages,
        }),
      },
    },
  }),
}));

const mockEngines = [
  {
    id: 'engine-1',
    name: 'MAT Core Engine',
    description: 'Core migration engine',
    version: '1.0.0',
    dockerImageName: 'mat-core:latest',
    status: 'running' as const,
    portStatus: {
      api: { exposed: true, hostPort: 8080 },
      mcp: { exposed: true, hostPort: 8081 },
    },
  },
  {
    id: 'engine-2',
    name: 'Oracle Migration Engine',
    description: 'Oracle database migration',
    // Deliberately not a 2.1.x: the version filter below asks for "1." and a
    // substring match would otherwise pick this engine up too.
    version: '2.4.0',
    dockerImageName: 'oracle-mig:v2',
    status: 'stopped' as const,
    portStatus: {
      api: { exposed: false, hostPort: undefined },
      mcp: { exposed: false, hostPort: undefined },
    },
  },
  {
    id: 'engine-3',
    name: 'PostgreSQL Engine',
    description: 'PostgreSQL migration tool',
    version: '1.5.2',
    dockerImageName: 'postgres-mig:latest',
    status: 'running' as const,
    portStatus: {
      api: { exposed: true, hostPort: 8082 },
      mcp: { exposed: false, hostPort: undefined },
    },
  },
];

function createTestRouter() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  // Re-parent the generated file route: added as-is it still carries its own
  // root, and the router rejects the tree as having two.
  const rootRoute = createRootRoute();
  const enginesRoute = Route.update({
    id: '/engines/',
    path: '/engines/',
    getParentRoute: () => rootRoute,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  const router = createRouter({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    routeTree: rootRoute.addChildren([enginesRoute] as any),
    history: createMemoryHistory({ initialEntries: ['/engines/'] }),
  });

  return { router, queryClient };
}

function renderWithRouter() {
  const { router, queryClient } = createTestRouter();

  return {
    ...render(
      // Cloudscape's own control labels (pagination's "Next page", token
      // dismiss, ...) come from this provider in the app too — without it they
      // render blank and cannot be found by label.
      <I18nProvider locale="en" messages={[cloudscapeMessages]}>
        <QueryClientProvider client={queryClient}>
          {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
          <RouterProvider router={router as any} />
        </QueryClientProvider>
      </I18nProvider>,
    ),
    queryClient,
  };
}

/**
 * Commit each `text` as a filter token, the way a user does.
 *
 * Two PropertyFilter behaviours drive this: typed text is matched against the
 * property *label* ("Name", "Docker image", ...) rather than its key, and it
 * only becomes a token once the autosuggest's entered-text option is chosen —
 * so click that option. Passing several texts builds several tokens (ANDed).
 */
async function applyFilter(
  user: ReturnType<typeof userEvent.setup>,
  ...texts: string[]
) {
  for (const text of texts) {
    const filterInput = await screen.findByPlaceholderText('Search engines');
    await user.click(filterInput);
    await user.type(filterInput, text);
    await user.click(await screen.findByRole('option', { name: /^Use:/ }));
  }
}

describe('Engines Index - PropertyFilter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListEngines.mockResolvedValue({ engines: mockEngines });
    mockListDockerImages.mockResolvedValue({ images: [] });
  });

  it('should render the engines table with all engines', async () => {
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('MAT Core Engine')).toBeInTheDocument();
      expect(screen.getByText('Oracle Migration Engine')).toBeInTheDocument();
      expect(screen.getByText('PostgreSQL Engine')).toBeInTheDocument();
    });
  });

  it('should filter engines by name using PropertyFilter', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('MAT Core Engine')).toBeInTheDocument();
    });

    await applyFilter(user, 'Name:Oracle');

    await waitFor(() => {
      expect(screen.getByText('Oracle Migration Engine')).toBeInTheDocument();
      expect(screen.queryByText('MAT Core Engine')).not.toBeInTheDocument();
      expect(screen.queryByText('PostgreSQL Engine')).not.toBeInTheDocument();
    });
  });

  it('should filter engines by status', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('MAT Core Engine')).toBeInTheDocument();
    });

    await applyFilter(user, 'Status=running');

    await waitFor(() => {
      expect(screen.getByText('MAT Core Engine')).toBeInTheDocument();
      expect(screen.getByText('PostgreSQL Engine')).toBeInTheDocument();
      expect(
        screen.queryByText('Oracle Migration Engine'),
      ).not.toBeInTheDocument();
    });
  });

  it('should filter engines by version', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('MAT Core Engine')).toBeInTheDocument();
    });

    await applyFilter(user, 'Version:1.');

    await waitFor(() => {
      expect(screen.getByText('MAT Core Engine')).toBeInTheDocument();
      expect(screen.getByText('PostgreSQL Engine')).toBeInTheDocument();
      expect(
        screen.queryByText('Oracle Migration Engine'),
      ).not.toBeInTheDocument();
    });
  });

  it('should filter engines by docker image name', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('MAT Core Engine')).toBeInTheDocument();
    });

    await applyFilter(user, 'Docker image:oracle');

    await waitFor(() => {
      expect(screen.getByText('Oracle Migration Engine')).toBeInTheDocument();
      expect(screen.queryByText('MAT Core Engine')).not.toBeInTheDocument();
    });
  });

  it('should support free text search across all fields', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('MAT Core Engine')).toBeInTheDocument();
    });

    await applyFilter(user, 'PostgreSQL');

    await waitFor(() => {
      expect(screen.getByText('PostgreSQL Engine')).toBeInTheDocument();
      expect(screen.queryByText('MAT Core Engine')).not.toBeInTheDocument();
    });
  });

  it('should support multiple filter tokens', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('MAT Core Engine')).toBeInTheDocument();
    });

    await applyFilter(user, 'Status=running', 'Version:1.0');

    await waitFor(() => {
      expect(screen.getByText('MAT Core Engine')).toBeInTheDocument();
      expect(screen.queryByText('PostgreSQL Engine')).not.toBeInTheDocument();
      expect(
        screen.queryByText('Oracle Migration Engine'),
      ).not.toBeInTheDocument();
    });
  });

  it('should display match count', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('MAT Core Engine')).toBeInTheDocument();
    });

    await applyFilter(user, 'Status=running');

    await waitFor(() => {
      // The count is rendered twice — once on show, once in the live region
      // that announces it — so both copies count as a pass.
      expect(screen.getAllByText(/2 matches/i)).not.toHaveLength(0);
    });
  });

  it('should reset to page 1 when filter changes', async () => {
    const user = userEvent.setup();
    const manyEngines = Array.from({ length: 25 }, (_, i) => ({
      ...mockEngines[0],
      id: `engine-${i}`,
      name: `Engine ${i}`,
    }));
    mockListEngines.mockResolvedValue({ engines: manyEngines });

    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Engine 0')).toBeInTheDocument();
    });

    // Go to page 2, which leaves the first page's engines behind.
    await user.click(await screen.findByRole('button', { name: /next page/i }));
    await waitFor(() => {
      expect(screen.queryByText('Engine 0')).not.toBeInTheDocument();
    });

    // Filtering resets to page 1, so the single match is on show even though
    // the list was left on a later page.
    await applyFilter(user, 'Name=Engine 0');

    await waitFor(() => {
      expect(screen.getByText('Engine 0')).toBeInTheDocument();
    });
  });

  it('should handle empty results', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('MAT Core Engine')).toBeInTheDocument();
    });

    await applyFilter(user, 'Name:NonExistent');

    await waitFor(() => {
      expect(screen.getAllByText(/0 matches/i)).not.toHaveLength(0);
      expect(screen.queryByText('MAT Core Engine')).not.toBeInTheDocument();
    });
  });
});
