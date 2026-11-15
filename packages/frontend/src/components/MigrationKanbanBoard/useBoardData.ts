/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * useBoardData — Transform raw props into a structured board model.
 *
 * Merges three data sources:
 * 1. Workflow XML → all task element definitions (the full set of tasks)
 * 2. Execution items → real-time status per element (which column)
 * 3. Engine tasks → tokens, engine names, task types (card metadata)
 *
 * Produces swimlanes (rows) and tasks positioned in the correct column.
 */

import { useEffect, useMemo, useState } from 'react';
import { applyEntityScope } from './entity-scope';
import type {
  ExecutionItem,
  ExecutionItemGroup,
  TaskItem,
  Wave,
  BoardTask,
  BoardTaskStatus,
  BoardColumn,
  Swimlane,
  BoardData,
} from './types';
import { BOARD_COLUMNS } from './types';
import {
  extractTaskElements,
  type XmlTaskElement,
  type SubWorkflowResolver,
} from '../../utils/bpmn-xml-utils';

// ─── Pure helper functions ──────────────────────────────────────────────────

/** Map execution item status to board column status */
function mapExecStatus(execStatus: ExecutionItem['status']): BoardTaskStatus {
  switch (execStatus) {
    case 'end':
      return 'completed';
    case 'error':
      return 'failed';
    case 'terminated':
      return 'skipped';
    case 'wait':
    case 'enter':
    case 'start':
    default:
      return 'inProgress';
  }
}

/** Build swimlanes from wave definitions, sorted by order */
function buildSwimlanes(waves: Wave[]): Swimlane[] {
  const nameOf = new Map(waves.map((w) => [w.id, w.name]));
  return waves
    .map((wave) => ({
      id: wave.id,
      name: wave.name,
      description: wave.description,
      status: wave.status,
      entityIds: wave.entityIds,
      excludedEntities: wave.excludedEntities,
      ...(wave.movedEntities
        ? {
            movedTo: Object.fromEntries(
              Object.entries(wave.movedEntities).map(([id, move]) => [
                id,
                nameOf.get(move.toWaveId) ?? move.toWaveId,
              ]),
            ),
          }
        : {}),
      order: wave.order,
      executionId: wave.executionId,
      startedAt: wave.startedAt,
      completedAt: wave.completedAt,
    }))
    .sort((a, b) => a.order - b.order);
}

/**
 * Group execution items by swimlane ID → element ID → items[].
 * Child execution items are prefixed with their parent CallActivity element ID
 * to match the prefixed task definitions from sub-workflow extraction.
 *
 * childExecIdToSwimlane maps child execution IDs to the swimlane they belong to
 * (same swimlane as their parent execution).
 */
function groupExecutionItems(
  groups: ExecutionItemGroup[],
  waves: Wave[],
  childExecIdToPrefix: Map<string, string>,
  childExecIdToSwimlane: Map<string, string>,
): Map<string, Map<string, ExecutionItem[]>> {
  const execIdToSwimlane = new Map(
    waves.flatMap((w) =>
      w.executionId ? [[w.executionId, w.id] as const] : [],
    ),
  );

  const result = new Map<string, Map<string, ExecutionItem[]>>();

  for (const group of groups) {
    const swimlaneId =
      execIdToSwimlane.get(group.executionId) ||
      childExecIdToSwimlane.get(group.executionId);
    if (!swimlaneId) continue;

    if (!result.has(swimlaneId)) {
      result.set(swimlaneId, new Map());
    }
    const swimlaneMap = result.get(swimlaneId)!;

    const prefix = childExecIdToPrefix.get(group.executionId);

    for (const item of group.items) {
      const elementId = prefix ? `${prefix}/${item.elementId}` : item.elementId;
      if (!swimlaneMap.has(elementId)) {
        swimlaneMap.set(elementId, []);
      }
      swimlaneMap.get(elementId)!.push(item);
    }
  }

  return result;
}

/** Create a BoardTask card from an execution item and its task definition */
function createExecutionCard(
  taskDef: XmlTaskElement,
  exec: ExecutionItem,
  swimlaneId: string,
  taskByKey: Map<string, TaskItem>,
  overrides?: Partial<BoardTask>,
): BoardTask {
  const meta =
    taskByKey.get(exec.id) ??
    (exec.taskToken ? taskByKey.get(exec.taskToken) : undefined);
  let status = mapExecStatus(exec.status);

  // Manual tasks (UserTask) in progress → "Action Required" column
  if (status === 'inProgress' && taskDef.type === 'bpmn:UserTask') {
    status = 'actionRequired';
  }

  return {
    id: exec.id,
    elementId: taskDef.id,
    name: exec.name || taskDef.name,
    ...(taskDef.labelKey ? { labelKey: taskDef.labelKey } : {}),
    elementType: taskDef.type,
    status,
    token: meta?.token ?? exec.taskToken,
    taskType: meta?.type,
    engineName: meta?.engineName || exec.engineName || taskDef.engineName,
    startedAt: exec.startedAt,
    finishedAt: exec.endedAt,
    error: exec.error ?? meta?.error,
    swimlaneId,
    parentWorkflowName: taskDef.parentWorkflowName,
    ...overrides,
  };
}

/** Build board task cards for a single swimlane */
function buildSwimlaneCards(
  swimlane: Swimlane,
  taskDefinitions: XmlTaskElement[],
  executionStateByElement: Map<string, ExecutionItem[]>,
  taskByKey: Map<string, TaskItem>,
  getLoopGroup?: (id: string) => Set<string> | null,
  getForwardReachable?: (fromIds: string[]) => Set<string>,
  conditionalTasks?: Set<string>,
  getMandatoryFromActive?: (activeElementIds: string[]) => Set<string>,
): BoardTask[] {
  const cards: BoardTask[] = [];

  // Element IDs with active (non-completed) exec items — for loop checks
  const activeElementIds = new Set<string>();
  for (const [elemId, items] of executionStateByElement.entries()) {
    if (items.some((i) => i.status !== 'end')) {
      activeElementIds.add(elemId);
    }
  }

  // Tasks guaranteed to run given where execution currently is
  const committedTasks =
    activeElementIds.size > 0
      ? getMandatoryFromActive?.([...activeElementIds])
      : undefined;

  for (const taskDef of taskDefinitions) {
    const executionItems = executionStateByElement.get(taskDef.id) || [];

    // No execution items → backlog, skipped, or hidden
    if (executionItems.length === 0) {
      console.log(
        `[buildSwimlaneCards] taskDef=${taskDef.id} has no exec items. workflowFinished=${executionStateByElement.size > 0 && activeElementIds.size === 0} activeSize=${activeElementIds.size}`,
      );
      const workflowFinished =
        executionStateByElement.size > 0 && activeElementIds.size === 0;

      if (workflowFinished) {
        // Workflow done, task was never reached → skipped
        cards.push({
          id: `${taskDef.id}:${swimlane.id}`,
          elementId: taskDef.id,
          name: taskDef.name,
          ...(taskDef.labelKey ? { labelKey: taskDef.labelKey } : {}),
          elementType: taskDef.type,
          status: 'skipped',
          engineName: taskDef.engineName,
          swimlaneId: swimlane.id,
          parentWorkflowName: taskDef.parentWorkflowName,
        });
      } else if (activeElementIds.size === 0) {
        // No active tasks yet (workflow not started) → show all as backlog
        cards.push({
          id: `${taskDef.id}:${swimlane.id}`,
          elementId: taskDef.id,
          name: taskDef.name,
          ...(taskDef.labelKey ? { labelKey: taskDef.labelKey } : {}),
          elementType: taskDef.type,
          status: 'backlog',
          engineName: taskDef.engineName,
          swimlaneId: swimlane.id,
          isConditional: conditionalTasks?.has(taskDef.id),
          isLoop: !!getLoopGroup?.(taskDef.id),
          parentWorkflowName: taskDef.parentWorkflowName,
        });
      } else {
        // Workflow in progress — only show backlog if reachable from active tasks.
        // If getForwardReachable returns an empty set (e.g., active elements are
        // CallActivities not in the task graph), treat all tasks as reachable.
        const reachable = getForwardReachable?.([...activeElementIds]);
        if (!reachable || reachable.size === 0 || reachable.has(taskDef.id)) {
          const isConditional =
            conditionalTasks?.has(taskDef.id) &&
            !committedTasks?.has(taskDef.id);
          cards.push({
            id: `${taskDef.id}:${swimlane.id}`,
            elementId: taskDef.id,
            name: taskDef.name,
            ...(taskDef.labelKey ? { labelKey: taskDef.labelKey } : {}),
            elementType: taskDef.type,
            status: 'backlog',
            engineName: taskDef.engineName,
            swimlaneId: swimlane.id,
            isConditional,
            isLoop: !!getLoopGroup?.(taskDef.id),
            parentWorkflowName: taskDef.parentWorkflowName,
          });
        }
        // else: not reachable from active tasks → hidden (no card created)
      }
      continue;
    }

    const completedItems = executionItems.filter((i) => i.status === 'end');
    const activeItems = executionItems.filter((i) => i.status !== 'end');

    const isLoop = !!getLoopGroup?.(taskDef.id);

    // Active iteration cards
    for (const activeItem of activeItems) {
      cards.push(
        createExecutionCard(taskDef, activeItem, swimlane.id, taskByKey, {
          isLoop,
        }),
      );
    }

    // Collapsed completed card (most recent iteration, with ×N badge)
    if (completedItems.length > 0) {
      const latest = completedItems.sort((a, b) => {
        const aTime = a.endedAt ? new Date(a.endedAt).getTime() : 0;
        const bTime = b.endedAt ? new Date(b.endedAt).getTime() : 0;
        return bTime - aTime;
      })[0];
      cards.push(
        createExecutionCard(taskDef, latest, swimlane.id, taskByKey, {
          status: 'completed',
          error: undefined,
          iterationCount:
            completedItems.length > 1 ? completedItems.length : undefined,
          isLoop,
        }),
      );
    }

    // Loop next-iteration backlog card
    const loopGroup = getLoopGroup?.(taskDef.id);
    if (
      completedItems.length > 0 &&
      activeItems.length === 0 &&
      loopGroup &&
      [...loopGroup].some((id) => id !== taskDef.id && activeElementIds.has(id))
    ) {
      cards.push({
        id: `${taskDef.id}:${swimlane.id}:next`,
        elementId: taskDef.id,
        name: taskDef.name,
        ...(taskDef.labelKey ? { labelKey: taskDef.labelKey } : {}),
        elementType: taskDef.type,
        status: 'backlog',
        swimlaneId: swimlane.id,
        isLoop: true,
        // A re-run has already run once, so "does it ever run" is settled — the
        // only question is whether another run is guaranteed from here.
        isConditional: !committedTasks?.has(taskDef.id),
        parentWorkflowName: taskDef.parentWorkflowName,
      });
    }
  }

  return cards;
}

// ─── Hook ───────────────────────────────────────────────────────────────────

/** Dependency graph helpers from useTaskDependencies */
interface DepsGraph {
  getLoopGroup: (elementId: string) => Set<string> | null;
  getForwardReachable: (fromIds: string[]) => Set<string>;
  getMandatoryFromActive: (activeElementIds: string[]) => Set<string>;
  conditionalTasks: Set<string>;
}

interface UseBoardDataInput {
  workflowXml: string;
  executionWorkflowXml?: string;
  executionItemGroups: ExecutionItemGroup[];
  tasks: TaskItem[];
  waves: Wave[];
  /** Dependency graph for the assessment workflow */
  assessmentDeps: DepsGraph;
  /** Dependency graph for the execution workflow (falls back to assessment) */
  executionDeps: DepsGraph;
  /** Translated column labels keyed by column ID */
  columnLabels: Record<string, string>;
  /** Resolver to fetch sub-workflow XML for CallActivity elements */
  subWorkflowResolver?: SubWorkflowResolver;
  /** Maps child execution instance ID → parent CallActivity element ID (prefix for scoping) */
  childExecIdToPrefix?: Map<string, string>;
  /** Maps child execution instance ID → swimlane ID (inherits from parent execution) */
  childExecIdToSwimlane?: Map<string, string>;
  /** Each entity's metadata, keyed by entity ID, for `mat:entityFilter` */
  entityMetadata?: Record<string, Record<string, unknown>>;
}

/**
 * Hook: build the complete board data model from raw inputs.
 *
 * XML extraction is async (uses bpmn-moddle `fromXML`), so we parse
 * task elements via useEffect + useState, then compute the board model
 * synchronously in useMemo once the parsed elements are available.
 */
export function useBoardData(input: UseBoardDataInput): BoardData {
  const {
    workflowXml,
    executionWorkflowXml,
    executionItemGroups,
    tasks,
    waves,
    assessmentDeps,
    executionDeps,
    columnLabels,
    subWorkflowResolver,
    childExecIdToPrefix,
    childExecIdToSwimlane,
    entityMetadata,
  } = input;

  // ── Async XML extraction via bpmn-moddle ──────────────────────────────
  const [assessmentTasks, setAssessmentTasks] = useState<XmlTaskElement[]>([]);
  const [executionTasks, setExecutionTasks] = useState<XmlTaskElement[]>([]);

  useEffect(() => {
    console.log(
      '[useBoardData] Extracting assessment tasks from XML, length:',
      workflowXml?.length,
      'hasResolver:',
      !!subWorkflowResolver,
    );
    extractTaskElements(workflowXml, subWorkflowResolver).then((tasks) => {
      console.log(
        '[useBoardData] Assessment tasks extracted:',
        tasks.length,
        tasks.map((t) => t.id),
      );
      setAssessmentTasks(tasks);
    });
  }, [workflowXml, subWorkflowResolver]);

  useEffect(() => {
    if (executionWorkflowXml) {
      extractTaskElements(executionWorkflowXml, subWorkflowResolver).then(
        setExecutionTasks,
      );
    } else {
      setExecutionTasks(assessmentTasks);
    }
  }, [executionWorkflowXml, assessmentTasks, subWorkflowResolver]);

  // ── Synchronous board computation ─────────────────────────────────────
  return useMemo(() => {
    const swimlanes = buildSwimlanes(waves);
    console.log(
      '[useBoardData:memo] swimlanes:',
      swimlanes.length,
      swimlanes.map((s) => `${s.id}(${s.status})`),
    );
    console.log(
      '[useBoardData:memo] assessmentTasks:',
      assessmentTasks.length,
      'executionTasks:',
      executionTasks.length,
    );
    console.log(
      '[useBoardData:memo] executionItemGroups:',
      executionItemGroups.length,
      executionItemGroups.map(
        (g) => `${g.executionId}(${g.items.length} items)`,
      ),
    );
    console.log(
      '[useBoardData:memo] waves:',
      waves.map((w) => `${w.id}(execId=${w.executionId})`),
    );
    const execItemsBySwimlane = groupExecutionItems(
      executionItemGroups,
      waves,
      childExecIdToPrefix || new Map(),
      childExecIdToSwimlane || new Map(),
    );
    console.log('[useBoardData:memo] execItemsBySwimlane keys:', [
      ...execItemsBySwimlane.keys(),
    ]);
    const taskByKey = new Map<string, TaskItem>();
    for (const t of tasks) {
      if (t.itemId) taskByKey.set(t.itemId, t);
      // A task the caller may not run carries no token (it is the capability the engine
      // accepts), so there is nothing to index it by — the card still appears, keyed by
      // its item id.
      if (t.token) taskByKey.set(t.token, t);
    }

    const boardTasks = swimlanes.flatMap((swimlane) => {
      const isAssessment = waves.find(
        (w) => w.id === swimlane.id,
      )?.isAssessment;
      const taskDefs = isAssessment ? assessmentTasks : executionTasks;
      const executionState =
        execItemsBySwimlane.get(swimlane.id) ||
        new Map<string, ExecutionItem[]>();
      console.log(
        `[useBoardData:memo] swimlane=${swimlane.id} isAssessment=${isAssessment} taskDefs=${taskDefs.length} executionState.size=${executionState.size}`,
      );
      const deps = isAssessment ? assessmentDeps : executionDeps;

      // Filter executionState to only include elements that are either:
      // 1. Task definitions (for status mapping), or
      // 2. Elements that DON'T interfere with activeElementIds logic
      // We keep task-matching items for status, and exclude non-task elements
      // (like CallActivities, Gateways, SequenceFlows) from activeElementIds.
      const taskDefIds = new Set(taskDefs.map((t) => t.id));
      const filteredExecutionState = new Map<string, ExecutionItem[]>();
      for (const [elemId, items] of executionState.entries()) {
        // Include if it matches a task definition OR if it's a task-type element
        if (taskDefIds.has(elemId)) {
          filteredExecutionState.set(elemId, items);
        }
      }

      const cards = buildSwimlaneCards(
        swimlane,
        taskDefs,
        filteredExecutionState,
        taskByKey,
        deps.getLoopGroup,
        deps.getForwardReachable,
        deps.conditionalTasks,
        deps.getMandatoryFromActive,
      );
      console.log(
        `[useBoardData:memo] swimlane=${swimlane.id} produced ${cards.length} cards (filteredExecState=${filteredExecutionState.size})`,
      );
      return entityMetadata && !isAssessment
        ? applyEntityScope(
            cards,
            swimlane.entityIds,
            taskDefs,
            entityMetadata,
            swimlane.excludedEntities,
          )
        : cards;
    });

    const columns: BoardColumn[] = BOARD_COLUMNS.map((col) => ({
      id: col.id,
      label: columnLabels[col.id] || col.id,
      color: col.color,
    }));

    return {
      columns,
      swimlanes,
      tasks: boardTasks,
      dependencies: [],
    };
  }, [
    assessmentTasks,
    executionTasks,
    executionItemGroups,
    tasks,
    waves,
    assessmentDeps,
    executionDeps,
    columnLabels,
    childExecIdToPrefix,
    childExecIdToSwimlane,
    entityMetadata,
  ]);
}
