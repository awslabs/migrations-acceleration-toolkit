/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { BpmnNode } from '../../XyBpmnViewer/types.js';
import { getStatusStyles, COLORS } from '../../XyBpmnViewer/nodes/shared.js';
import { EDITOR_HANDLE_STYLE } from './shared.js';
import {
  ExclusiveGatewayMarker,
  ParallelGatewayMarker,
  InclusiveGatewayMarker,
} from '../../shared/bpmn-icons.js';

export const EditorGatewayNode = memo(
  ({ data, selected }: NodeProps<BpmnNode>) => {
    const { stroke, strokeWidth, opacity } = getStatusStyles(
      data.executionStatus,
      selected || data.isSelected,
      data.hasExecution,
    );
    const size = 50;
    const half = size / 2;
    const isParallel = data.bpmnType === 'bpmn:ParallelGateway';
    const isInclusive = data.bpmnType === 'bpmn:InclusiveGateway';
    const markerColor =
      selected || data.isSelected ? stroke : COLORS.iconDefault;

    return (
      <div style={{ opacity, width: size, height: size, position: 'relative' }}>
        <svg width={size} height={size}>
          <polygon
            points={`${half},2 ${size - 2},${half} ${half},${size - 2} 2,${half}`}
            fill={COLORS.nodeFill}
            stroke={stroke}
            strokeWidth={strokeWidth}
          />
          {isParallel && (
            <ParallelGatewayMarker color={markerColor} center={half} />
          )}
          {!isParallel && !isInclusive && (
            <ExclusiveGatewayMarker color={markerColor} />
          )}
          {isInclusive && (
            <InclusiveGatewayMarker color={markerColor} center={half} />
          )}
        </svg>
        <Handle
          type="target"
          position={Position.Left}
          style={EDITOR_HANDLE_STYLE}
        />
        <Handle
          type="source"
          position={Position.Right}
          style={EDITOR_HANDLE_STYLE}
        />
      </div>
    );
  },
);

EditorGatewayNode.displayName = 'EditorGatewayNode';
