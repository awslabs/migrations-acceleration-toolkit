/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Dashboard, Widget } from ':mat/backend';
import { DashboardBuilder } from './index';

// t(key) → key so assertions match on stable keys, independent of i18n loading.
// These tests are about the component's own behaviour, so the caller may make every
// call; gating itself is covered by useCanCall's tests and by the specs that vary it.
vi.mock('../../hooks/useCanCall', () => ({
  useCanCall: () => () => true,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const mockSaveDashboard = vi.fn();

vi.mock('../../hooks/useBackend', () => ({
  useBackend: () => ({
    resources: {
      saveDashboard: {
        mutationOptions: () => ({ mutationFn: mockSaveDashboard }),
      },
    },
  }),
}));

const SAMPLE_WIDGET: Widget = {
  view: 'bar',
  scope: 'global',
  metrics: [['Resources/Platform', 'Resource', 'Count', { GroupBy: 'status' }]],
};

// Stub the heavy children: the board renders each widget's title and exposes the
// per-widget edit/remove actions; the modal exposes a button that emits a widget.
vi.mock('../DashboardView', () => ({
  DashboardView: ({
    dashboard,
    renderItemSettings,
  }: {
    dashboard: Dashboard;
    renderItemSettings?: (index: number) => React.ReactNode;
  }) => (
    <div data-testid="dashboard-view">
      {dashboard.widgets.map((widget, index) => (
        <div key={index}>
          <span>{widget.title ?? `widget-${index}`}</span>
          {renderItemSettings?.(index)}
        </div>
      ))}
    </div>
  ),
}));

vi.mock('../MetricBuilder/MetricBuilderModal', () => ({
  MetricBuilderModal: ({
    visible,
    initialWidget,
    onSave,
  }: {
    visible: boolean;
    initialWidget?: Widget;
    onSave: (widget: Widget) => void;
  }) =>
    visible ? (
      <button
        data-testid="modal-save"
        onClick={() =>
          onSave({
            ...SAMPLE_WIDGET,
            title: initialWidget?.title ?? 'New widget',
          })
        }
      >
        modal-save
      </button>
    ) : null,
}));

function renderBuilder(props: Parameters<typeof DashboardBuilder>[0] = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <DashboardBuilder {...props} />
    </QueryClientProvider>,
  );
}

function button(name: string): HTMLElement {
  return screen.getByRole('button', { name });
}

/**
 * The header's "Add metric" action. The builder offers a second one inside the
 * empty state, so with no widgets yet the name alone is ambiguous — take the
 * header's, which is there in every state.
 */
function addMetricButton(): HTMLElement {
  return screen.getAllByRole('button', { name: 'builder.addMetric' })[0];
}

// Cloudscape renders a native <button> with the `disabled` attribute.
function isDisabled(el: HTMLElement): boolean {
  return el.hasAttribute('disabled');
}

describe('DashboardBuilder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the empty state and disables save until named with a widget', async () => {
    const user = userEvent.setup();
    renderBuilder();

    expect(screen.getByText('builder.empty')).toBeTruthy();
    expect(isDisabled(button('builder.save'))).toBe(true);

    // A name alone isn't enough — a widget is required too.
    await user.type(
      screen.getByPlaceholderText('builder.namePlaceholder'),
      'My dashboard',
    );
    expect(isDisabled(button('builder.save'))).toBe(true);
  });

  it('adds a widget through the modal and enables save once named', async () => {
    const user = userEvent.setup();
    renderBuilder();

    await user.click(addMetricButton());
    await user.click(screen.getByTestId('modal-save'));

    expect(await screen.findByText('New widget')).toBeTruthy();
    // A widget alone isn't enough — save needs a name too.
    expect(isDisabled(button('builder.save'))).toBe(true);

    await user.type(
      screen.getByPlaceholderText('builder.namePlaceholder'),
      'My dashboard',
    );
    expect(isDisabled(button('builder.save'))).toBe(false);
  });

  it('saves the dashboard and reports the saved result', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const saved: Dashboard = {
      id: 'dash-1',
      name: 'My dashboard',
      scope: 'global',
      widgets: [SAMPLE_WIDGET as Dashboard['widgets'][number]],
    };
    mockSaveDashboard.mockResolvedValue({ dashboard: saved });

    renderBuilder({ onSaved });

    await user.type(
      screen.getByPlaceholderText('builder.namePlaceholder'),
      'My dashboard',
    );
    await user.click(addMetricButton());
    await user.click(screen.getByTestId('modal-save'));
    await user.click(button('builder.save'));

    await waitFor(() => {
      expect(mockSaveDashboard).toHaveBeenCalledTimes(1);
      expect(onSaved).toHaveBeenCalledWith(saved);
    });
    const [[input]] = mockSaveDashboard.mock.calls;
    expect(input.dashboard.name).toBe('My dashboard');
    expect(input.dashboard.widgets).toHaveLength(1);
  });

  it('removes a widget via its actions', async () => {
    const user = userEvent.setup();
    renderBuilder({
      initialDashboard: {
        name: 'Seeded',
        scope: 'global',
        widgets: [
          {
            title: 'Only widget',
            view: 'bar',
            metrics: [
              [
                'Resources/Platform',
                'Resource',
                'Count',
                { GroupBy: 'status' },
              ],
            ],
          },
        ],
      } as Dashboard,
    });

    expect(screen.getByText('Only widget')).toBeTruthy();

    await user.click(button('builder.widgetActions'));
    await user.click(screen.getByText('builder.removeWidget'));

    await waitFor(() => {
      expect(screen.queryByText('Only widget')).toBeNull();
    });
    expect(screen.getByText('builder.empty')).toBeTruthy();
  });

  it('renders the edit title and a cancel button when editing', () => {
    renderBuilder({
      initialDashboard: {
        name: 'Seeded',
        scope: 'global',
        widgets: [SAMPLE_WIDGET as Dashboard['widgets'][number]],
      },
      onCancel: vi.fn(),
    });

    expect(screen.getByText('builder.editTitle')).toBeTruthy();
    expect(button('builder.cancel')).toBeTruthy();
  });
});
