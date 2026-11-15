/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { BpmnNode } from '../types.js';
import { getStatusStyles, INVISIBLE_HANDLE_STYLE, COLORS } from './shared.js';
import {
  ExclusiveGatewayMarker,
  ParallelGatewayMarker,
  InclusiveGatewayMarker,
} from '../../shared/bpmn-icons.js';

export const GatewayNode = memo(({ data }: NodeProps<BpmnNode>) => {
  const { stroke, strokeWidth, opacity } = getStatusStyles(
    data.executionStatus,
    data.isSelected,
    data.hasExecution,
  );

  const size = 50;
  const half = size / 2;

  const isParallel = data.bpmnType === 'bpmn:ParallelGateway';
  const isInclusive = data.bpmnType === 'bpmn:InclusiveGateway';

  const markerColor = data.isSelected ? stroke : COLORS.iconDefault;

  return (
    <div
      style={{
        opacity,
        width: size,
        height: size,
        position: 'relative',
      }}
    >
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
        style={INVISIBLE_HANDLE_STYLE}
      />
      <Handle
        type="source"
        position={Position.Right}
        style={INVISIBLE_HANDLE_STYLE}
      />
    </div>
  );
});

GatewayNode.displayName = 'GatewayNode';
