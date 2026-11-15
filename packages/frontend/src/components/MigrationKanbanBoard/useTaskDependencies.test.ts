/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Tests for the task dependency graph. These run directly on the abstract graph
 * (ExpandedWorkflowGraph) — just nodes and edges, no BPMN XML or parsing.
 *
 * Three fixtures, increasing in structure:
 *   linear   start → a → b → end
 *   diamond  start → a → gw ─┬→ b ─┐
 *                            └→ c ─┴→ d → end        (b, c optional; d mandatory)
 *   loop     start → assess → gwR ─┬→ issues ⟲→ assess
 *                                  └→ recommend → gwC ─┬→ end
 *                                                      └⟲→ assess
 */
import { describe, expect, it } from 'vitest';
import type { ExpandedWorkflowGraph } from '../../utils/bpmn-xml-utils';
import { computeDependencyGraph } from './useTaskDependencies';

function makeGraph(config: {
  tasks: string[];
  start?: string[];
  end?: string[];
  gateways?: string[];
  parallelJoins?: string[];
  edges: [string, string][];
}): ExpandedWorkflowGraph {
  const outgoing = new Map<string, string[]>();
  for (const [from, to] of config.edges) {
    const list = outgoing.get(from) ?? [];
    list.push(to);
    outgoing.set(from, list);
  }
  return {
    taskIds: new Set(config.tasks),
    startEventIds: new Set(config.start ?? []),
    endEventIds: new Set(config.end ?? []),
    outgoing,
    divergingGatewayIds: new Set(config.gateways ?? []),
    parallelJoinIds: new Set(config.parallelJoins ?? []),
    callActivities: [],
  };
}

const linear = makeGraph({
  tasks: ['a', 'b'],
  start: ['start'],
  end: ['end'],
  edges: [
    ['start', 'a'],
    ['a', 'b'],
    ['b', 'end'],
  ],
});

const diamond = makeGraph({
  tasks: ['a', 'b', 'c', 'd'],
  start: ['start'],
  end: ['end'],
  gateways: ['gw'],
  edges: [
    ['start', 'a'],
    ['a', 'gw'],
    ['gw', 'b'],
    ['gw', 'c'],
    ['b', 'd'],
    ['c', 'd'],
    ['d', 'end'],
  ],
});

const loop = makeGraph({
  tasks: ['assess', 'issues', 'recommend'],
  start: ['start'],
  end: ['end'],
  gateways: ['gwR', 'gwC'],
  edges: [
    ['start', 'assess'],
    ['assess', 'gwR'],
    ['gwR', 'issues'],
    ['gwR', 'recommend'],
    ['issues', 'assess'],
    ['recommend', 'gwC'],
    ['gwC', 'end'],
    ['gwC', 'assess'],
  ],
});

describe('conditionalTasks — skippable iff the workflow can finish without it', () => {
  it('marks nothing skippable on a straight-line workflow', () => {
    expect(computeDependencyGraph(linear).conditionalTasks).toEqual(new Set());
  });

  it('marks only the branch arms skippable, not the reconverging task', () => {
    expect(computeDependencyGraph(diamond).conditionalTasks).toEqual(
      new Set(['b', 'c']),
    );
  });

  it('marks only the skippable arm of the assessment loop', () => {
    expect(computeDependencyGraph(loop).conditionalTasks).toEqual(
      new Set(['issues']),
    );
  });

  it('returns empty when the graph has no end event', () => {
    const noEnd = makeGraph({
      tasks: ['a', 'b'],
      start: ['start'],
      edges: [
        ['start', 'a'],
        ['a', 'b'],
      ],
    });
    expect(computeDependencyGraph(noEnd).conditionalTasks).toEqual(new Set());
  });
});

describe('task dependency edges — resolved task-to-task across gateways', () => {
  it('links tasks through an intervening gateway', () => {
    const { getRelated } = computeDependencyGraph(diamond);
    expect(new Set(getRelated('a').successors)).toEqual(new Set(['b', 'c']));
    expect(new Set(getRelated('d').predecessors)).toEqual(new Set(['b', 'c']));
  });
});

describe('getForwardReachable — every downstream task across branches', () => {
  it('reaches both arms and their merge from before the fork', () => {
    const reachable = computeDependencyGraph(diamond).getForwardReachable([
      'a',
    ]);
    expect(reachable.has('b')).toBe(true);
    expect(reachable.has('c')).toBe(true);
    expect(reachable.has('d')).toBe(true);
  });
});

describe('getLoopGroup — cycle membership', () => {
  it('returns null when there is no cycle', () => {
    const { getLoopGroup } = computeDependencyGraph(diamond);
    expect(getLoopGroup('a')).toBeNull();
    expect(getLoopGroup('d')).toBeNull();
  });

  it('groups every task in the assessment cycle together', () => {
    expect(computeDependencyGraph(loop).getLoopGroup('assess')).toEqual(
      new Set(['assess', 'issues', 'recommend']),
    );
  });
});

describe('getMandatoryFromActive — mandatory iff every path onward crosses it', () => {
  it('reports the downstream task on a straight-line path', () => {
    expect(
      computeDependencyGraph(linear).getMandatoryFromActive(['a']),
    ).toEqual(new Set(['a', 'b']));
  });

  it('reports a reconverging task past a gateway, not the branch arms', () => {
    const mandatory = computeDependencyGraph(diamond).getMandatoryFromActive([
      'a',
    ]);
    expect(mandatory.has('d')).toBe(true);
    expect(mandatory.has('b')).toBe(false);
    expect(mandatory.has('c')).toBe(false);
  });

  it('reports the loop-spine task guaranteed before the next decision', () => {
    expect(
      computeDependencyGraph(loop)
        .getMandatoryFromActive(['issues'])
        .has('assess'),
    ).toBe(true);
  });

  it('excludes a re-run that depends on a not-yet-taken branch', () => {
    expect(
      computeDependencyGraph(loop)
        .getMandatoryFromActive(['recommend'])
        .has('assess'),
    ).toBe(false);
  });

  it('reports a task that all onward paths funnel through, even past a gateway', () => {
    expect(
      computeDependencyGraph(loop)
        .getMandatoryFromActive(['assess'])
        .has('recommend'),
    ).toBe(true);
  });
});
