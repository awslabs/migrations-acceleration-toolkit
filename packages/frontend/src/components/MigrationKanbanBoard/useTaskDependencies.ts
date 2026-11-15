/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * useTaskDependencies — Build a task dependency graph from BPMN XML.
 *
 * Uses shared bpmn-xml-utils functions to parse and expand CallActivities,
 * then computes dependency edges, loop groups, reachability, and conditional tasks.
 */

import { useEffect, useState } from 'react';
import type { TaskDependency } from './types';
import {
  computeInDegree,
  expandCallActivities,
  type ExpandedWorkflowGraph,
  type SubWorkflowResolver,
} from '../../utils/bpmn-xml-utils';

// ─── Public interface ───────────────────────────────────────────────────────

interface DependencyGraph {
  dependencies: TaskDependency[];
  predecessors: Map<string, Set<string>>;
  successors: Map<string, Set<string>>;
  getRelated: (elementId: string) => {
    predecessors: string[];
    successors: string[];
  };
  loopGroups: Set<string>[];
  getLoopGroup: (elementId: string) => Set<string> | null;
  getForwardReachable: (fromIds: string[]) => Set<string>;
  getMandatoryFromActive: (activeElementIds: string[]) => Set<string>;
  conditionalTasks: Set<string>;
}

// ─── Generic BFS utility ────────────────────────────────────────────────────

interface JoinConfig {
  // Nodes that must wait for all incoming branches before they proceed.
  ids: Set<string>;
  // Incoming-edge count per join node.
  incomingCount: Map<string, number>;
}

// Returns the set of nodes reachable from `starts`. Nodes in `excluded` are
// treated as removed: traversal never enters them and they're absent from the
// result.
//
// With `joins`, a join node is only entered once all its incoming branches have
// reached it (any-branch entry otherwise). A branch that never arrives — for
// instance one blocked by `excluded` — keeps the join unreached.
//
// Pass `joins` when the reachability answer must respect parallel (AND)
// synchronization — e.g. deciding whether removing one branch actually stops
// the flow, where any-branch entry would wrongly report the flow continuing.
// Omit it for plain "can I get from A to B at all" reachability (dependency
// edges, loop detection), where join semantics don't matter.
function bfs(
  starts: Iterable<string>,
  getNeighbors: (id: string) => Iterable<string>,
  excluded?: Set<string>,
  joins?: JoinConfig,
): Set<string> {
  const visited = new Set<string>(excluded);
  const arrivals = new Map<string, Set<string>>();
  const worklist: string[] = [];
  for (const s of starts) {
    if (!visited.has(s)) {
      visited.add(s);
      worklist.push(s);
    }
  }
  for (let i = 0; i < worklist.length; i++) {
    const cur = worklist[i];
    for (const next of getNeighbors(cur)) {
      if (joins?.ids.has(next)) {
        const seen = arrivals.get(next) ?? new Set<string>();
        seen.add(cur);
        arrivals.set(next, seen);
        // Wait for every incoming branch. A join with no known incoming count
        // is treated as never-satisfied rather than firing immediately, so a
        // mismatch between the join set and the count map fails closed.
        const required = joins.incomingCount.get(next) ?? Infinity;
        if (seen.size < required) continue;
      }
      if (!visited.has(next)) {
        visited.add(next);
        worklist.push(next);
      }
    }
  }
  if (excluded) for (const e of excluded) visited.delete(e);
  return visited;
}

// ─── Task dependency extraction ─────────────────────────────────────────────

function extractTaskDependencies(
  taskIds: Set<string>,
  outgoing: Map<string, string[]>,
): TaskDependency[] {
  const dependencies: TaskDependency[] = [];
  const seen = new Set<string>();

  for (const taskId of taskIds) {
    const visited = new Set<string>([taskId]);
    const worklist = [...(outgoing.get(taskId) || [])];
    for (const s of worklist) visited.add(s);

    for (let i = 0; i < worklist.length; i++) {
      const cur = worklist[i];
      if (taskIds.has(cur)) {
        const key = `${taskId}:${cur}`;
        if (!seen.has(key)) {
          seen.add(key);
          dependencies.push({ from: taskId, to: cur });
        }
      } else {
        for (const next of outgoing.get(cur) || []) {
          if (!visited.has(next)) {
            visited.add(next);
            worklist.push(next);
          }
        }
      }
    }
  }
  return dependencies;
}

function buildDependencyMaps(dependencies: TaskDependency[]) {
  const predecessors = new Map<string, Set<string>>();
  const successors = new Map<string, Set<string>>();
  for (const { from, to } of dependencies) {
    if (!predecessors.has(to)) predecessors.set(to, new Set());
    predecessors.get(to)!.add(from);
    if (!successors.has(from)) successors.set(from, new Set());
    successors.get(from)!.add(to);
  }
  return { predecessors, successors };
}

// ─── Loop group detection ───────────────────────────────────────────────────

function detectLoopGroups(successors: Map<string, Set<string>>): {
  loopGroups: Set<string>[];
  getLoopGroup: (id: string) => Set<string> | null;
} {
  const taskSuccessors = (id: string): Iterable<string> =>
    successors.get(id) || [];
  const allTaskIds = new Set([...successors.keys()]);

  const taskToGroupIdx = new Map<string, number>();
  const loopGroups: Set<string>[] = [];

  for (const taskId of allTaskIds) {
    if (taskToGroupIdx.has(taskId)) continue;
    const reachable = bfs(successors.get(taskId) || [], taskSuccessors);
    if (!reachable.has(taskId)) continue;

    const group = new Set<string>([taskId]);
    for (const other of allTaskIds) {
      if (other === taskId || taskToGroupIdx.has(other)) continue;
      if (
        reachable.has(other) &&
        bfs(successors.get(other) || [], taskSuccessors).has(taskId)
      ) {
        group.add(other);
      }
    }
    const idx = loopGroups.length;
    loopGroups.push(group);
    for (const id of group) taskToGroupIdx.set(id, idx);
  }

  const getLoopGroup = (elementId: string): Set<string> | null => {
    const idx = taskToGroupIdx.get(elementId);
    return idx !== undefined ? loopGroups[idx] : null;
  };

  return { loopGroups, getLoopGroup };
}

// ─── Conditional task detection ─────────────────────────────────────────────
//
// Mandatory/conditional detection is exact for structured workflows: single
// end, exclusive/inclusive decisions, and parallel forks that re-join. Shapes
// it does NOT handle, and how each fails:
//
//   - Concurrent branches that terminate without re-joining: a task required by
//     only one branch may be reported conditional (under-reported mandatory),
//     because reachability from the other branch still finds an end.
//   - Inclusive (OR) gateway joins that fire on a runtime-chosen subset of
//     branches: treated as ordinary any-branch reachability, so a task on a
//     branch that happens to always fire may be reported conditional.
//   - Multiple end events: "reaches any end" is used, so a task only some ends
//     depend on may be reported conditional.
//
// All failures are in the same safe direction — over-reporting conditional
// (hideable), never over-reporting mandatory — and none occur in the current
// workflows. There is currently no channel to surface such a case to the user,
// so this note is the record for whoever adds a workflow that hits one.

function detectConditionalTasks(
  outgoing: Map<string, string[]>,
  taskIds: Set<string>,
  startEventIds: Set<string>,
  endEventIds: Set<string>,
  joins: JoinConfig,
): Set<string> {
  if (endEventIds.size === 0 || startEventIds.size === 0) return new Set();

  const rawNeighbors = (id: string): Iterable<string> => outgoing.get(id) || [];
  const conditional = new Set<string>();

  for (const taskId of taskIds) {
    const reached = bfs(startEventIds, rawNeighbors, new Set([taskId]), joins);
    if ([...endEventIds].some((e) => reached.has(e))) {
      conditional.add(taskId);
    }
  }
  return conditional;
}

// ─── Graph computation ──────────────────────────────────────────────────────

export function computeDependencyGraph(
  graph: ExpandedWorkflowGraph,
): DependencyGraph {
  const { taskIds, startEventIds, endEventIds, outgoing, parallelJoinIds } =
    graph;

  const joins: JoinConfig = {
    ids: parallelJoinIds,
    incomingCount: computeInDegree(outgoing),
  };

  const dependencies = extractTaskDependencies(taskIds, outgoing);
  const { predecessors, successors } = buildDependencyMaps(dependencies);

  const taskSuccessors = (id: string): Iterable<string> =>
    successors.get(id) || [];

  const getRelated = (elementId: string) => ({
    predecessors: [...(predecessors.get(elementId) || [])],
    successors: [...(successors.get(elementId) || [])],
  });

  const getForwardReachable = (fromIds: string[]): Set<string> =>
    bfs(fromIds, taskSuccessors);

  const bpmnNeighbors = (id: string): Iterable<string> =>
    outgoing.get(id) || [];
  // Guaranteed = every route from the active elements to an end passes through
  // the task. Tested per task: remove it, and if the active elements can no
  // longer reach any end, it was unavoidable. See the conditional-task section
  // above for the shapes this does not cover.
  const getMandatoryFromActive = (activeElementIds: string[]): Set<string> => {
    if (endEventIds.size === 0) return new Set();
    const mandatory = new Set<string>();
    for (const taskId of taskIds) {
      const reached = bfs(
        activeElementIds,
        bpmnNeighbors,
        new Set([taskId]),
        joins,
      );
      if (![...endEventIds].some((e) => reached.has(e))) {
        mandatory.add(taskId);
      }
    }
    return mandatory;
  };

  const { loopGroups, getLoopGroup } = detectLoopGroups(successors);
  const conditionalTasks = detectConditionalTasks(
    outgoing,
    taskIds,
    startEventIds,
    endEventIds,
    joins,
  );

  return {
    dependencies,
    predecessors,
    successors,
    getRelated,
    loopGroups,
    getLoopGroup,
    getForwardReachable,
    getMandatoryFromActive,
    conditionalTasks,
  };
}

const EMPTY_GRAPH: DependencyGraph = {
  dependencies: [],
  predecessors: new Map(),
  successors: new Map(),
  getRelated: () => ({ predecessors: [], successors: [] }),
  loopGroups: [],
  getLoopGroup: () => null,
  getForwardReachable: () => new Set(),
  getMandatoryFromActive: () => new Set(),
  conditionalTasks: new Set(),
};

// ─── Hook ───────────────────────────────────────────────────────────────────

export function useTaskDependencies(
  workflowXml: string,
  resolver?: SubWorkflowResolver,
): DependencyGraph {
  const [graph, setGraph] = useState<DependencyGraph>(EMPTY_GRAPH);

  useEffect(() => {
    if (!workflowXml) {
      setGraph(EMPTY_GRAPH);
      return;
    }

    let cancelled = false;

    expandCallActivities(workflowXml, resolver).then((expanded) => {
      if (!cancelled) {
        setGraph(computeDependencyGraph(expanded));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [workflowXml, resolver]);

  return graph;
}
