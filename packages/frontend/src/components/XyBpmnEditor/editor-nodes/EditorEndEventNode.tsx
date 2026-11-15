/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { BpmnNode } from '../../XyBpmnViewer/types.js';
import { getStatusStyles, COLORS } from '../../XyBpmnViewer/nodes/shared.js';
import { StatusCircle } from '../../XyBpmnViewer/nodes/StatusCircle.js';
import { EDITOR_HANDLE_STYLE } from './shared.js';

export const EditorEndEventNode = memo(
  ({ data, selected }: NodeProps<BpmnNode>) => {
    const { stroke, strokeWidth, opacity } = getStatusStyles(
      data.executionStatus,
      selected || data.isSelected,
      data.hasExecution,
    );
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
          style={EDITOR_HANDLE_STYLE}
        />
      </div>
    );
  },
);

EditorEndEventNode.displayName = 'EditorEndEventNode';
