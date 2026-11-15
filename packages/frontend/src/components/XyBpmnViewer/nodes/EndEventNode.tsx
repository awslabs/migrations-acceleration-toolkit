/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { BpmnNode } from '../types.js';
import { getStatusStyles, INVISIBLE_HANDLE_STYLE, COLORS } from './shared.js';
import { StatusCircle } from './StatusCircle.js';

export const EndEventNode = memo(({ data }: NodeProps<BpmnNode>) => {
  const { stroke, strokeWidth, opacity } = getStatusStyles(
    data.executionStatus,
    data.isSelected,
    data.hasExecution,
  );

  // End events have a slightly thicker base border
  const effectiveStrokeWidth = Math.max(strokeWidth, 2);

  return (
    <div style={{ opacity, width: 36, height: 36, position: 'relative' }}>
      <svg width={36} height={36}>
        <circle
          cx={18}
          cy={18}
          r={15}
          fill={COLORS.nodeFill}
          stroke={stroke}
          strokeWidth={effectiveStrokeWidth}
        />
      </svg>
      {/* Status indicator centered */}
      <div
        style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
        }}
      >
        <StatusCircle status={data.executionStatus} size={16} />
      </div>
      <Handle
        type="target"
        position={Position.Left}
        style={INVISIBLE_HANDLE_STYLE}
      />
    </div>
  );
});

EndEventNode.displayName = 'EndEventNode';
