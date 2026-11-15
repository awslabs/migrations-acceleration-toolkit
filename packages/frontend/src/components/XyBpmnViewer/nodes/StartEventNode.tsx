/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { BpmnNode } from '../types.js';
import { getStatusStyles, INVISIBLE_HANDLE_STYLE, COLORS } from './shared.js';
import { StatusCircle } from './StatusCircle.js';

export const StartEventNode = memo(({ data }: NodeProps<BpmnNode>) => {
  const { stroke, strokeWidth, opacity } = getStatusStyles(
    data.executionStatus,
    data.isSelected,
    data.hasExecution,
  );

  return (
    <div style={{ opacity, width: 36, height: 36, position: 'relative' }}>
      <svg width={36} height={36}>
        <circle
          cx={18}
          cy={18}
          r={16}
          fill={COLORS.nodeFill}
          stroke={stroke}
          strokeWidth={strokeWidth}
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
        type="source"
        position={Position.Right}
        style={INVISIBLE_HANDLE_STYLE}
      />
    </div>
  );
});

StartEventNode.displayName = 'StartEventNode';
