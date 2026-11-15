/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { BpmnNode } from '../types.js';
import { getStatusStyles, INVISIBLE_HANDLE_STYLE, COLORS } from './shared.js';
import { CautionIcon } from '../../shared/bpmn-icons.js';

export const BoundaryEventNode = memo(({ data }: NodeProps<BpmnNode>) => {
  const { stroke, strokeWidth, opacity } = getStatusStyles(
    data.executionStatus,
    data.isSelected,
    data.hasExecution,
  );

  const size = 36;
  const cx = size / 2;
  const cy = size / 2;

  return (
    <div style={{ opacity, width: size, height: size }}>
      <svg width={size} height={size}>
        <circle
          cx={cx}
          cy={cy}
          r={16}
          fill={COLORS.nodeFill}
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeDasharray="4 2"
        />
        <CautionIcon />
      </svg>

      <Handle
        type="source"
        position={Position.Bottom}
        style={INVISIBLE_HANDLE_STYLE}
      />
    </div>
  );
});

BoundaryEventNode.displayName = 'BoundaryEventNode';
