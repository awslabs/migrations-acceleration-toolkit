/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * MigrationKanbanBoard — Type definitions
 *
 * All interfaces for the standalone Kanban board component.
 */

import type { TaskItem } from '../../types/api';

export type { TaskItem };

// ─── Input Props Types ──────────────────────────────────────────────────────

/** Execution item from the orchestrator (real-time state per BPMN element) */
export interface ExecutionItem {
  id: string;
  elementId: string;
  name?: string;
  type: string;
  status: 'enter' | 'start' | 'wait' | 'end' | 'terminated' | 'error';
  startedAt?: string;
  endedAt?: string;
  taskToken?: string;
  engineName?: string;
  error?: string;
}

/** Wave/swimlane definition — assessment is treated as wave order 0 */
export interface Wave {
  id: string;
  name: string;
  description?: string;
  order: number;
  entityIds: string[];
  /** Entities its engine excluded from the wave → when each was excluded */
  excludedEntities?: Record<string, string>;
  /** Entities moved out of the wave after it started → the wave each went to */
  movedEntities?: Record<string, { toWaveId: string; movedAt: string }>;
  status: string;
  executionId?: string;
  startedAt?: string;
  completedAt?: string;
  /** True for the assessment swimlane (uses assessment workflow XML) */
  isAssessment?: boolean;
}

// ─── Board Model Types ──────────────────────────────────────────────────────

export type BoardTaskStatus =
  | 'actionRequired'
  | 'inProgress'
  | 'failed'
  | 'backlog'
  | 'completed'
  | 'skipped';

export const BOARD_COLUMNS = [
  { id: 'actionRequired', color: 'var(--color-text-status-warning, #e07714)' },
  { id: 'inProgress', color: 'var(--color-text-status-info, #0972d3)' },
  { id: 'backlog', color: 'var(--color-text-status-inactive, #5f6b7a)' },
  { id: 'completed', color: 'var(--color-text-status-success, #037f0c)' },
] as const satisfies ReadonlyArray<{ id: BoardTaskStatus; color: string }>;

export type BoardColumnId = (typeof BOARD_COLUMNS)[number]['id'];

// failed folds into actionRequired and skipped into completed; both keep their
// own status so the card can still be styled distinctly within the column.
export function getDisplayColumn(status: BoardTaskStatus): BoardColumnId {
  if (status === 'failed') return 'actionRequired';
  if (status === 'skipped') return 'completed';
  return status;
}

export function cardSortRank(status: BoardTaskStatus): number {
  if (status === 'failed') return -1;
  if (status === 'skipped') return 1;
  return 0;
}

export const STATUS_STYLED_CARDS = new Set<BoardTaskStatus>([
  'actionRequired',
  'failed',
  'completed',
  'skipped',
]);

export const FOREGROUND_COLUMNS = new Set<BoardColumnId>([
  'actionRequired',
  'inProgress',
]);

/** BPMN element types that appear as tasks on the board */
export type TaskElementType =
  | 'bpmn:ServiceTask'
  | 'bpmn:UserTask'
  | 'bpmn:SendTask'
  | 'bpmn:ReceiveTask';

/** Collapsed task category (2 buckets from 4 BPMN element types) */
export type CategoryKey = 'automated' | 'manual';

/** Maps each BPMN element type to its display category */
export const TYPE_CATEGORY: Record<TaskElementType, CategoryKey> = {
  'bpmn:ServiceTask': 'automated',
  'bpmn:SendTask': 'automated',
  'bpmn:ReceiveTask': 'automated',
  'bpmn:UserTask': 'manual',
};

/** Maps XML local names to bpmn:-prefixed element types */
export const LOCAL_NAME_TO_TYPE: Record<string, TaskElementType> = {
  serviceTask: 'bpmn:ServiceTask',
  userTask: 'bpmn:UserTask',
  sendTask: 'bpmn:SendTask',
  receiveTask: 'bpmn:ReceiveTask',
};

/** A task card on the board */
export interface BoardTask {
  /** Unique key (elementId or elementId:waveId for per-wave tasks) */
  id: string;
  /** BPMN element ID from workflow XML */
  elementId: string;
  /** Human-readable task name (from the BPMN `name` attribute; English) */
  name: string;
  /**
   * Engine-supplied i18n key for a localised label, from `mat:labelKey`.
   * Resolve with `useTaskLabel` rather than reading `name` directly.
   */
  labelKey?: string;
  /** BPMN element type */
  elementType: TaskElementType;
  /** Current status → determines which column the card is in */
  status: BoardTaskStatus;
  /** Engine task token (for linking to task detail page) */
  token?: string;
  /** Task type (sync/async/user) */
  taskType?: 'sync' | 'async' | 'user';
  /** Engine name providing this task */
  engineName?: string;
  /** When this task started */
  startedAt?: string;
  /** When this task finished */
  finishedAt?: string;
  /** Error message if failed */
  error?: string;
  /** Which swimlane this task belongs to */
  swimlaneId: string;
  /** Number of completed iterations (for collapsed completed cards in loops) */
  iterationCount?: number;
  /** True if this task is behind a conditional gateway (may be skipped) */
  isConditional?: boolean;
  /** True if this task is part of a loop group (may repeat) */
  isLoop?: boolean;
  /** Name of the parent nested workflow (CallActivity) if from a sub-workflow */
  parentWorkflowName?: string;
  /** How many of the wave's entities the task is for, from its
   * `mat:entityFilter`. Wave swimlanes only, when entity metadata is given. */
  entityCount?: number;
  /** The scope's name from `mat:entityFilterLabel` (e.g. "DataPump + DMS"). */
  entityScopeLabel?: string;
}

/** A horizontal swimlane (row) — one per wave + one for assessment */
export interface Swimlane {
  /** Unique ID ('assessment' or wave ID) */
  id: string;
  /** Display name */
  name: string;
  /** Optional description */
  description?: string;
  /** Wave status (or 'running'/'completed' for assessment) */
  status: string;
  /** Entity IDs in this wave */
  entityIds: string[];
  /** The wave's excluded entities, each with when it was excluded */
  excludedEntities?: Record<string, string>;
  /** Entities moved to another wave → the name of the wave each went to */
  movedTo?: Record<string, string>;
  /** Sort order (0 for assessment, then wave.order) */
  order: number;
  /** The execution instance ID for this swimlane, if available */
  executionId?: string;
  /** When this swimlane's execution started */
  startedAt?: string;
  /** When this swimlane's execution completed */
  completedAt?: string;
}

/** A column definition */
export interface BoardColumn {
  id: BoardColumnId;
  label: string;
  color: string;
}

/** Dependency edge between two tasks */
export interface TaskDependency {
  /** Source task element ID (upstream / predecessor) */
  from: string;
  /** Target task element ID (downstream / successor) */
  to: string;
}

/** Terminal wave statuses — waves that are done and should not be actionable */
export const TERMINAL_WAVE_STATUSES = new Set([
  'completed',
  'end',
  'failed',
  'skipped',
  'cancelled',
]);

/** Terminal board task statuses — tasks that are done */
export const TERMINAL_TASK_STATUSES = new Set([
  'completed',
  'failed',
  'skipped',
]);

/** The complete board data model */
export interface BoardData {
  /** Column definitions (ordered left to right) */
  columns: BoardColumn[];
  /** Swimlane definitions (ordered top to bottom) */
  swimlanes: Swimlane[];
  /** All task cards */
  tasks: BoardTask[];
  /** Dependency edges between tasks */
  dependencies: TaskDependency[];
}

export interface BoardViewPreferences {
  showConditional: boolean;
  openInSidePanel: boolean;
  visibleColumns: BoardColumnId[];
}

// ─── Component Props ────────────────────────────────────────────────────────

/** A group of execution items from a single execution instance */
export interface ExecutionItemGroup {
  /** The execution instance ID */
  executionId: string;
  /** Execution items from this instance */
  items: ExecutionItem[];
}

export interface MigrationKanbanBoardProps {
  /**
   * Each entity's metadata, keyed by entity ID (`migration.entities`). When
   * given, a wave card whose `mat:entityFilter` matches none of its wave's
   * entities is hidden until it runs, and the rest carry an entity count.
   */
  entityMetadata?: Record<string, Record<string, unknown>>;
  /** BPMN XML for the assessment workflow */
  workflowXml: string;
  /** BPMN XML for the execution workflow (used for wave swimlanes). Falls back to workflowXml if not provided. */
  executionWorkflowXml?: string;
  /** Resolver to fetch sub-workflow XML for CallActivity elements (nested workflows) */
  subWorkflowResolver?: (calledElement: string) => Promise<string | null>;
  /** Maps child execution instance ID → parent CallActivity element ID (for scoping) */
  childExecIdToPrefix?: Map<string, string>;
  /** Maps child execution instance ID → swimlane ID (inherits from parent execution) */
  childExecIdToSwimlane?: Map<string, string>;
  /** Execution items grouped by execution instance (assessment + wave executions) */
  executionItemGroups: ExecutionItemGroup[];
  /** Engine task instances with tokens/metadata */
  tasks: TaskItem[];
  /** Wave definitions for swimlane rows. Empty array if no waves yet. */
  waves: Wave[];
  /**
   * Aggregate migration status. Only used to decide whether a `failed` wave may
   * be re-run: the backend refuses a re-run on a cancelled migration (its
   * executing waves were marked failed on the way out), so the button is hidden
   * rather than offered and rejected.
   */
  migrationStatus?: string;
  /** Currently selected card ID (for highlight border — uses execution item ID, stable across status transitions) */
  selectedCardId?: string | null;
  /** Callback when a task card is clicked */
  onTaskClick?: (token: string, cardId: string) => void;
  /** When true, task clicks open the side panel instead of navigating to the full task screen. */
  openInSidePanel?: boolean;
  /** Called from the preferences modal when the "open in side panel" toggle changes. */
  onOpenInSidePanelChange?: (value: boolean) => void;
  /** Callback to navigate to wave planning. When provided, shows a "Plan Waves" button. */
  onPlanWaves?: () => void;
  /** Callback to start a planned wave, or re-run a failed one. When provided, shows "Start Wave"/"Re-run Wave" in the swimlane header. */
  onStartWave?: (waveId: string) => void;
  /** Callback when tasks change status (move between columns). Used for notifications. */
  onTaskChange?: (
    changes: Array<{
      name: string;
      elementId: string;
      swimlaneId: string;
      from: BoardTaskStatus;
      to: BoardTaskStatus;
    }>,
  ) => void;
}
