/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Icon } from '@cloudscape-design/components';
import type { IconProps } from '@cloudscape-design/components';
import type { BpmnNode } from '../types.js';
import { getStatusStyles, INVISIBLE_HANDLE_STYLE, COLORS } from './shared.js';
import { StatusCircle } from './StatusCircle.js';

const TASK_TYPE_ICONS: Record<string, IconProps.Name> = {
  'bpmn:UserTask': 'user-profile',
  'bpmn:ServiceTask': 'settings',
  'bpmn:SendTask': 'upload',
  'bpmn:ReceiveTask': 'download',
};

export const TaskNode = memo(({ data }: NodeProps<BpmnNode>) => {
  const { fill, stroke, strokeWidth, opacity } = getStatusStyles(
    data.executionStatus,
    data.isSelected,
    data.hasExecution,
  );

  const lines = data.label.split(/\n/);
  const iconName = TASK_TYPE_ICONS[data.bpmnType];

  return (
    <div
      style={{
        opacity,
        width: 100,
        height: 80,
        position: 'relative',
      }}
    >
      <svg width={100} height={80}>
        <rect
          x={1}
          y={1}
          width={98}
          height={78}
          rx={10}
          ry={10}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
        />
      </svg>

      {/* Status circle - top left */}
      <div style={{ position: 'absolute', top: 4, left: 6 }}>
        <StatusCircle status={data.executionStatus} size={14} />
      </div>

      {/* Task type icon - top right */}
      {iconName && (
        <div style={{ position: 'absolute', top: 5, right: 6, fontSize: 12 }}>
          <Icon name={iconName} size="small" />
        </div>
      )}

      {/* Label */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: 100,
          height: 80,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          padding: '14px 8px 4px',
          boxSizing: 'border-box',
          fontSize: 11,
          fontFamily: 'Arial, sans-serif',
          lineHeight: 1.2,
          color: COLORS.nodeLabel,
          pointerEvents: 'none',
        }}
      >
        <span>
          {lines.map((line, i) => (
            <span key={i}>
              {line}
              {i < lines.length - 1 && <br />}
            </span>
          ))}
        </span>
      </div>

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

TaskNode.displayName = 'TaskNode';
