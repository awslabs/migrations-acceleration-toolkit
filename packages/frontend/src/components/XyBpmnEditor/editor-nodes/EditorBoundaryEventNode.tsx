/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { BpmnNode } from '../../XyBpmnViewer/types.js';
import { getStatusStyles, COLORS } from '../../XyBpmnViewer/nodes/shared.js';
import { EDITOR_HANDLE_STYLE } from './shared.js';
import { CautionIcon } from '../../shared/bpmn-icons.js';

export const EditorBoundaryEventNode = memo(
  ({ data, selected }: NodeProps<BpmnNode>) => {
    const { stroke, strokeWidth, opacity } = getStatusStyles(
      data.executionStatus,
      selected || data.isSelected,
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
          style={EDITOR_HANDLE_STYLE}
        />
      </div>
    );
  },
);

EditorBoundaryEventNode.displayName = 'EditorBoundaryEventNode';
