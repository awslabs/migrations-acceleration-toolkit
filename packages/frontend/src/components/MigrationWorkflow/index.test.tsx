/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { MigrationWorkflow, type MigrationWorkflowExecution } from './index';
import type { TaskItem } from '../../types/api';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    // Interpolated values are appended, so a test can assert both the key that
    // was used and what was substituted into it.
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${Object.values(values).join(' ')}` : key,
  }),
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}));

// The viewer parses BPMN and lays it out with xyflow, neither of which works in
// jsdom — this view's job is to mount it with the right XML, so record that.
vi.mock('../XyBpmnViewer/index.js', () => ({
  XyBpmnViewer: ({ xml }: { xml: string }) => (
    <div data-testid="bpmn-viewer">{xml}</div>
  ),
}));

const ASSESSMENT_XML = '<definitions id="oracle-migration" />';
const WAVE_XML = '<definitions id="oracle-migration-execution" />';

function execution(overrides: Record<string, unknown> = {}) {
  return {
    instanceId: 'inst-001',
    workflowId: 'mat-database:oracle-migration',
    workflowVersion: '1.2.0',
    status: 'running',
    items: [{ status: 'end' }, { status: 'end' }, { status: 'wait' }] as Array<{
      status: string;
    }>,
    startedAt: '2024-01-15T10:00:00Z',
    ...overrides,
  };
}

const assessmentVersion = {
  name: 'Oracle Migration',
  version: '1.2.0',
  xml: ASSESSMENT_XML,
};

const waveVersion = {
  name: 'Oracle Migration - Wave Execution',
  version: '1.2.0',
  xml: WAVE_XML,
};

function task(overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    token: 'tok-1',
    name: 'Discover Inventory',
    type: 'user',
    instanceId: 'inst-001',
    taskDefinitionName: 'discover-inventory',
    engineName: 'mat-database',
    status: 'completed',
    startedAt: '2024-01-15T10:00:00Z',
    finishedAt: '2024-01-15T10:01:00Z',
    ...overrides,
  } as TaskItem;
}

/** The single-instance case: a migration whose waves have not started. */
function assessmentOnly(
  overrides: Record<string, unknown> = {},
  tasks?: TaskItem[],
): MigrationWorkflowExecution[] {
  return [
    {
      id: 'assessment',
      label: 'Assessment',
      execution: execution(overrides),
      workflowVersion: assessmentVersion,
      tasks,
    },
  ];
}

/** The phase dropdown's trigger, or null when only one phase exists. */
function selector() {
  return screen.queryByRole('button', {
    name: /execution\.phaseSelectorLabel/,
  });
}

/** Open the phase dropdown and pick a phase by its name. */
async function choosePhase(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(selector()!);
  await user.click(screen.getByRole('option', { name }));
}

describe('MigrationWorkflow', () => {
  it('shows the phase details, then the diagram, then the task timeline', () => {
    const { container } = render(
      <MigrationWorkflow executions={assessmentOnly()} />,
    );

    const headings = Array.from(container.querySelectorAll('h2')).map(
      (h) => h.textContent,
    );
    expect(headings).toEqual([
      // The heading names the phase it is showing.
      'execution.phaseDetailsNamed Assessment',
      'execution.workflowDiagram',
      'execution.taskTimeline (0)',
    ]);
  });

  it('lists the phase tasks, most recent first, with a count', () => {
    const { container } = render(
      <MigrationWorkflow
        executions={assessmentOnly({}, [
          task({ token: 'tok-early', name: 'Discover Inventory' }),
          task({
            token: 'tok-late',
            name: 'Review Assessment',
            status: 'started',
            startedAt: '2024-01-15T10:05:00Z',
            finishedAt: undefined,
          }),
        ])}
      />,
    );

    // Cloudscape renders the counter in its own span inside the heading.
    const timelineHeading = Array.from(container.querySelectorAll('h2')).at(-1);
    expect(timelineHeading?.textContent).toBe('execution.taskTimeline (2)');
    const rows = screen.getAllByRole('row').slice(1); // drop the header row
    expect(rows[0].textContent).toContain('Review Assessment');
    expect(rows[1].textContent).toContain('Discover Inventory');
    // The still-running task has no finish time, so its duration is open-ended.
    expect(rows[0].textContent).toContain('common:status.started');
    expect(rows[1].textContent).toContain('common:status.completed');
  });

  it('reports an empty timeline for a phase that has run no tasks', () => {
    render(<MigrationWorkflow executions={assessmentOnly({}, [])} />);

    expect(screen.getByText('execution.noTasks')).toBeTruthy();
    expect(screen.getByText('execution.noPhaseTasksDescription')).toBeTruthy();
  });

  it('renders the execution details', () => {
    render(
      <MigrationWorkflow
        executions={assessmentOnly({ tags: ['oracle', 'prod'] })}
      />,
    );

    expect(screen.getByText('inst-001')).toBeTruthy();
    expect(screen.getByText('Oracle Migration')).toBeTruthy();
    expect(screen.getByText('1.2.0')).toBeTruthy();
    expect(screen.getByText('execution.statusRunning')).toBeTruthy();
    // Only the two items that reached 'end' count as executed.
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('oracle')).toBeTruthy();
    expect(screen.getByText('prod')).toBeTruthy();
  });

  it('reports a finished execution as completed with its end time', () => {
    render(
      <MigrationWorkflow
        executions={assessmentOnly({
          status: 'end',
          endedAt: '2024-01-15T10:02:30Z',
        })}
      />,
    );

    expect(screen.getByText('execution.statusCompleted')).toBeTruthy();
    expect(screen.getByText('2m 30s')).toBeTruthy();
  });

  it('mounts the diagram with the workflow XML', () => {
    render(<MigrationWorkflow executions={assessmentOnly()} />);

    expect(screen.getByTestId('bpmn-viewer').textContent).toBe(ASSESSMENT_XML);
  });

  it('offers no phase selector for a single workflow instance', () => {
    render(<MigrationWorkflow executions={assessmentOnly()} />);

    expect(selector()).toBeNull();
  });

  describe('with waves under way', () => {
    /** Assessment finished, wave 1 still running, wave 2 finished. */
    const executions: MigrationWorkflowExecution[] = [
      {
        id: 'assessment',
        label: 'Assessment',
        execution: execution({
          status: 'end',
          endedAt: '2024-01-15T10:02:30Z',
        }),
        workflowVersion: assessmentVersion,
        tasks: [task({ token: 'tok-assess', name: 'Review Assessment' })],
      },
      {
        id: 'wave-2',
        label: 'Wave 2',
        execution: execution({
          instanceId: 'inst-wave-2',
          workflowId: 'mat-database:oracle-migration:execution',
          status: 'end',
          endedAt: '2024-01-15T11:00:00Z',
        }),
        workflowVersion: waveVersion,
        tasks: [
          task({
            token: 'tok-wave-2',
            name: 'Migrate Wave 2',
            instanceId: 'inst-wave-2',
          }),
        ],
      },
      {
        id: 'wave-1',
        label: 'Wave 1',
        execution: execution({
          instanceId: 'inst-wave-1',
          workflowId: 'mat-database:oracle-migration:execution',
          status: 'running',
        }),
        workflowVersion: waveVersion,
        tasks: [
          task({
            token: 'tok-wave-1',
            name: 'Migrate Wave 1',
            instanceId: 'inst-wave-1',
            status: 'started',
            finishedAt: undefined,
          }),
        ],
      },
    ];

    it('starts on the instance still in flight rather than the assessment', () => {
      render(<MigrationWorkflow executions={executions} />);

      expect(screen.getByText('inst-wave-1')).toBeTruthy();
      expect(screen.getByTestId('bpmn-viewer').textContent).toBe(WAVE_XML);
      expect(screen.getByText('Migrate Wave 1')).toBeTruthy();
    });

    it('leaves a short phase list unfiltered', async () => {
      const user = userEvent.setup();
      render(<MigrationWorkflow executions={executions} />);

      await user.click(selector()!);

      // Three phases fit on screen, so the dropdown offers no search box.
      expect(screen.queryByRole('combobox')).toBeNull();
    });

    it('switches details, diagram and task timeline together on selection', async () => {
      const user = userEvent.setup();
      const { container } = render(
        <MigrationWorkflow executions={executions} />,
      );

      await choosePhase(user, 'Assessment');

      // The heading names the phase now on show.
      expect(container.querySelector('h2')?.textContent).toBe(
        'execution.phaseDetailsNamed Assessment',
      );
      expect(screen.getByText('inst-001')).toBeTruthy();
      expect(screen.getByText('Oracle Migration')).toBeTruthy();
      expect(screen.getByTestId('bpmn-viewer').textContent).toBe(
        ASSESSMENT_XML,
      );
      // The timeline follows the selection: the assessment's task replaces the
      // wave's, rather than both phases' tasks piling up in one table.
      expect(screen.getByText('Review Assessment')).toBeTruthy();
      expect(screen.queryByText('Migrate Wave 1')).toBeNull();
    });

    it('keeps an explicit choice when another instance is running', async () => {
      const user = userEvent.setup();
      const { rerender } = render(
        <MigrationWorkflow executions={executions} />,
      );

      await choosePhase(user, 'Wave 2');
      expect(screen.getByText('inst-wave-2')).toBeTruthy();

      // A later poll reports wave 1 still running — the chosen instance stays.
      rerender(<MigrationWorkflow executions={[...executions]} />);
      expect(screen.getByText('inst-wave-2')).toBeTruthy();
    });
  });

  describe('with many waves', () => {
    /** A migration whose waves outnumber what a segmented control could hold. */
    const executions: MigrationWorkflowExecution[] = [
      {
        id: 'assessment',
        label: 'Assessment',
        execution: execution({ status: 'end' }),
        workflowVersion: assessmentVersion,
      },
      ...Array.from({ length: 12 }, (_, idx) => ({
        id: `wave-${idx + 1}`,
        label: `Wave ${idx + 1}`,
        execution: execution({
          instanceId: `inst-wave-${idx + 1}`,
          status: idx === 11 ? 'running' : 'end',
        }),
        workflowVersion: waveVersion,
      })),
    ];

    it('offers every phase in the dropdown', async () => {
      const user = userEvent.setup();
      render(<MigrationWorkflow executions={executions} />);

      await user.click(selector()!);

      const options = screen
        .getAllByRole('option')
        .map((option) => option.textContent);
      expect(options).toHaveLength(13);
      expect(options).toContain('Assessment');
      expect(options).toContain('Wave 12');
      // Past a handful of phases the dropdown is filterable, so a long wave
      // list can be searched rather than scrolled.
      expect(screen.getByRole('combobox')).toBeTruthy();
    });

    it('opens on the running wave and can switch to a distant one', async () => {
      const user = userEvent.setup();
      const { container } = render(
        <MigrationWorkflow executions={executions} />,
      );

      expect(container.querySelector('h2')?.textContent).toBe(
        'execution.phaseDetailsNamed Wave 12',
      );

      await choosePhase(user, 'Wave 3');

      expect(container.querySelector('h2')?.textContent).toBe(
        'execution.phaseDetailsNamed Wave 3',
      );
      expect(screen.getByText('inst-wave-3')).toBeTruthy();
    });
  });
});
