/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * useTaskChangeDetection — Detect when tasks move between columns.
 *
 * Compares board task cards between renders and fires a callback
 * when tasks change status or new cards appear (e.g., new loop iteration).
 * Skips the initial render to avoid reporting all tasks as "new".
 */

import { useEffect, useRef } from 'react';
import type { BoardTask, BoardTaskStatus } from './types';

/** A detected task status change */
export interface TaskChange {
  /** Task name */
  name: string;
  /** BPMN element ID */
  elementId: string;
  /** Swimlane the task belongs to */
  swimlaneId: string;
  /** Previous status (undefined for newly appeared cards) */
  from: BoardTaskStatus;
  /** New status */
  to: BoardTaskStatus;
}

/**
 * Detect task status changes between renders.
 * Tracks each card by its unique ID to detect loop iterations.
 */
export function useTaskChangeDetection(
  tasks: BoardTask[],
  onTaskChange?: (changes: TaskChange[]) => void,
): void {
  interface CardState {
    status: BoardTaskStatus;
    iterationCount?: number;
  }

  const prevMap = useRef<Map<string, CardState> | null>(null);

  useEffect(() => {
    // Build current map: card ID → state
    const currentMap = new Map<string, CardState>();
    for (const task of tasks) {
      currentMap.set(task.id, {
        status: task.status,
        iterationCount: task.iterationCount,
      });
    }

    // Skip initial load — treat first non-empty data as baseline (silent).
    // This handles the async XML parse delay: tasks arrive as empty → populated.
    if (prevMap.current === null || prevMap.current.size === 0) {
      prevMap.current = new Map(currentMap);
      return;
    }

    const changes: TaskChange[] = [];

    for (const task of tasks) {
      const prev = prevMap.current.get(task.id);

      if (prev === undefined) {
        // New card appeared — skip backlog (initial placement)
        if (task.status !== 'backlog') {
          changes.push({
            name: task.name,
            elementId: task.elementId,
            swimlaneId: task.swimlaneId,
            from: 'backlog',
            to: task.status,
          });
        }
      } else if (prev.status !== task.status) {
        // Status changed
        changes.push({
          name: task.name,
          elementId: task.elementId,
          swimlaneId: task.swimlaneId,
          from: prev.status,
          to: task.status,
        });
      } else if (
        task.iterationCount &&
        prev.iterationCount !== task.iterationCount
      ) {
        // Same status but iteration count increased (loop completed again)
        changes.push({
          name: task.name,
          elementId: task.elementId,
          swimlaneId: task.swimlaneId,
          from: task.status,
          to: task.status,
        });
      }
    }

    // Update ref
    prevMap.current = new Map(currentMap);

    if (changes.length > 0 && onTaskChange) {
      onTaskChange(changes);
    }
  }, [tasks, onTaskChange]);
}
