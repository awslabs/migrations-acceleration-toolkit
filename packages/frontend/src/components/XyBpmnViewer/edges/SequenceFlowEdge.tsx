/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { memo, useMemo } from 'react';
import { BaseEdge, EdgeLabelRenderer, type EdgeProps } from '@xyflow/react';
import type { BpmnEdge, ElementExecutionStatus } from '../types.js';
import { STATUS_COLORS, UNREACHED_OPACITY, COLORS } from '../nodes/shared.js';
import {
  DOT_RADIUS,
  buildPath,
  computeEdgePoints,
  waypointsToRoutingPoints,
} from '../../shared/edge-routing.js';

function getEdgeStyles(
  status: ElementExecutionStatus,
  isSelected: boolean,
  hasExecution: boolean,
): {
  stroke: string;
  strokeWidth: number;
  strokeDasharray: string;
  opacity: number;
  className: string;
  dotColor: string;
} {
  const base = {
    strokeDasharray: '8 4',
    className: 'xy-bpmn-flow-animated',
  };

  if (isSelected) {
    return {
      ...base,
      stroke: STATUS_COLORS.selected.stroke,
      strokeWidth: 2,
      opacity: 1,
      dotColor: STATUS_COLORS.selected.stroke,
    };
  }

  switch (status) {
    case 'completed':
      return {
        ...base,
        stroke: STATUS_COLORS.completed.stroke,
        strokeWidth: 1.5,
        opacity: 1,
        dotColor: STATUS_COLORS.completed.stroke,
      };
    case 'active':
      return {
        ...base,
        stroke: STATUS_COLORS.active.stroke,
        strokeWidth: 1.5,
        opacity: 1,
        dotColor: STATUS_COLORS.active.stroke,
      };
    case 'failed':
      return {
        ...base,
        stroke: STATUS_COLORS.failed.stroke,
        strokeWidth: 1.5,
        opacity: 1,
        dotColor: STATUS_COLORS.failed.stroke,
      };
    case 'waiting':
      return {
        ...base,
        stroke: STATUS_COLORS.waiting.stroke,
        strokeWidth: 1.5,
        opacity: 1,
        dotColor: STATUS_COLORS.waiting.stroke,
      };
    default:
      return {
        ...base,
        stroke: hasExecution ? COLORS.iconDefault : COLORS.edgeDefault,
        strokeWidth: 1.5,
        opacity: hasExecution ? UNREACHED_OPACITY : 1,
        dotColor: hasExecution ? COLORS.iconDefault : COLORS.edgeDefault,
      };
  }
}

export const SequenceFlowEdge = memo(
  ({
    id,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    data,
    selected,
  }: EdgeProps<BpmnEdge>) => {
    const routingPoints = useMemo(
      () => waypointsToRoutingPoints(data?.waypoints),
      [data?.waypoints],
    );

    const allPoints = useMemo(
      () =>
        computeEdgePoints(
          routingPoints,
          sourceX,
          sourceY,
          targetX,
          targetY,
          sourcePosition,
          targetPosition,
        ),
      [
        routingPoints,
        sourceX,
        sourceY,
        targetX,
        targetY,
        sourcePosition,
        targetPosition,
      ],
    );

    const path = useMemo(() => buildPath(allPoints), [allPoints]);

    if (!data) return null;

    const {
      stroke,
      strokeWidth,
      strokeDasharray,
      opacity,
      className,
      dotColor,
    } = getEdgeStyles(
      data.executionStatus,
      selected ?? false,
      data.hasExecution,
    );

    const midIdx = Math.floor(allPoints.length / 2);
    const labelX =
      data.labelPosition?.x ??
      (allPoints[midIdx - 1].x + allPoints[midIdx].x) / 2;
    const labelY =
      data.labelPosition?.y ??
      (allPoints[midIdx - 1].y + allPoints[midIdx].y) / 2;

    return (
      <>
        <BaseEdge
          id={id}
          path={path}
          style={{ stroke, strokeWidth, strokeDasharray, opacity }}
          className={className}
        />
        <circle
          cx={sourceX}
          cy={sourceY}
          r={DOT_RADIUS}
          fill={dotColor}
          opacity={opacity}
        />
        <circle
          cx={targetX}
          cy={targetY}
          r={DOT_RADIUS}
          fill={dotColor}
          opacity={opacity}
        />
        {data.label && (
          <EdgeLabelRenderer>
            <div
              className="nodrag nopan"
              style={{
                position: 'absolute',
                transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
                fontSize: 11,
                fontFamily: 'Arial, sans-serif',
                color: COLORS.labelText,
                background: 'rgba(255, 255, 255, 0.9)',
                padding: '2px 4px',
                borderRadius: 3,
                pointerEvents: 'all',
                maxWidth: 120,
                textAlign: 'center',
                lineHeight: 1.2,
                opacity,
              }}
            >
              {data.label}
            </div>
          </EdgeLabelRenderer>
        )}
      </>
    );
  },
);

SequenceFlowEdge.displayName = 'SequenceFlowEdge';
