/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { CSSProperties } from 'react';
import type { ElementExecutionStatus } from '../types.js';

// Shared colour palette for BPMN diagram elements
export const COLORS = {
  edgeDefault: '#555',
  iconDefault: '#666',
  nodeBorder: '#333',
  nodeFill: '#ffffff',
  nodeLabel: '#333',
  labelText: '#555',
} as const;

// Z-index layers — edges above nodes, boundary events above tasks
export const Z_INDEX = {
  node: 0,
  boundaryEvent: 2000,
  edge: 3000,
} as const;

export const STATUS_COLORS = {
  completed: { stroke: '#16b378', fill: '#16b378' },
  active: { stroke: '#0972d3', fill: '#0972d3' },
  waiting: { stroke: '#f89256', fill: '#f89256' },
  failed: { stroke: '#d91515', fill: '#d91515' },
  selected: { stroke: '#7d2ae8' },
  default: { stroke: COLORS.iconDefault, fill: COLORS.iconDefault },
} as const;

export const UNREACHED_OPACITY = 0.55;

interface StatusStyles {
  fill: string;
  stroke: string;
  strokeWidth: number;
  opacity: number;
  animation: string | undefined;
}

/**
 * Get styles for node shapes.
 * Flowcraft-inspired: thin borders, white fill. Borders only visible on
 * selected state (thicker + coloured). Status is communicated via the
 * status circle indicator, not the box fill/stroke.
 */
export function getStatusStyles(
  status: ElementExecutionStatus,
  isSelected: boolean,
  hasExecution = true,
): StatusStyles {
  const base: StatusStyles = {
    fill: COLORS.nodeFill,
    stroke: COLORS.nodeBorder,
    strokeWidth: 1,
    opacity: hasExecution && !status ? UNREACHED_OPACITY : 1,
    animation: undefined,
  };

  if (isSelected) {
    base.stroke = STATUS_COLORS.selected.stroke;
    base.strokeWidth = 2;
    base.opacity = 1;
  }

  return base;
}

export const INVISIBLE_HANDLE_STYLE: CSSProperties = {
  opacity: 0,
  width: 1,
  height: 1,
  minWidth: 0,
  minHeight: 0,
  border: 'none',
  background: 'transparent',
  pointerEvents: 'none',
};

/**
 * i18n keys for BPMN node type labels. Use with t(`nodeTypes.${bpmnType}`).
 * Static fallback for non-React contexts — prefer t() in components.
 */
export const TASK_TYPE_LABELS: Record<string, string> = {
  'bpmn:StartEvent': 'Start Event',
  'bpmn:EndEvent': 'End Event',
  'bpmn:ServiceTask': 'Service Task',
  'bpmn:UserTask': 'User Task',
  'bpmn:SendTask': 'Send Task',
  'bpmn:ReceiveTask': 'Receive Task',
  'bpmn:CallActivity': 'Nested Workflow',
  'bpmn:Task': 'Task',
  'bpmn:ExclusiveGateway': 'Exclusive Gateway',
  'bpmn:ParallelGateway': 'Parallel Gateway',
  'bpmn:InclusiveGateway': 'Inclusive Gateway',
  'bpmn:SequenceFlow': 'Sequence Flow',
  'bpmn:BoundaryEvent': 'Boundary Event',
};
