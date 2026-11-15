/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { memo, useCallback } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Icon } from '@cloudscape-design/components';
import type { BpmnNode } from '../types.js';
import { getStatusStyles, INVISIBLE_HANDLE_STYLE, COLORS } from './shared.js';
import { StatusCircle } from './StatusCircle.js';

export const CallActivityNode = memo(({ id, data }: NodeProps<BpmnNode>) => {
  const { fill, stroke, strokeWidth, opacity } = getStatusStyles(
    data.executionStatus,
    data.isSelected,
    data.hasExecution,
  );

  const lines = data.label.split(/\n/);
  const isExpanded = data.isExpanded as boolean | undefined;
  const onToggleExpand = data.onToggleExpand as
    | ((id: string) => void)
    | undefined;
  const hasCalledElement = !!data.metadata?.calledElement?.workflowName;

  const handleExpandClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onToggleExpand?.(id);
    },
    [id, onToggleExpand],
  );

  const nodeWidth = isExpanded ? (data.expandedWidth as number) || 100 : 100;
  const nodeHeight = isExpanded ? (data.expandedHeight as number) || 80 : 80;

  return (
    <div
      style={{
        opacity,
        width: nodeWidth,
        height: nodeHeight,
        position: 'relative',
      }}
    >
      <svg width={nodeWidth} height={nodeHeight}>
        <rect
          x={1}
          y={1}
          width={nodeWidth - 2}
          height={nodeHeight - 2}
          rx={10}
          ry={10}
          fill={fill}
          stroke={stroke}
          strokeWidth={Math.max(strokeWidth, 2)}
        />
      </svg>

      {/* Status circle - top left */}
      <div style={{ position: 'absolute', top: 4, left: 6 }}>
        <StatusCircle status={data.executionStatus} size={14} />
      </div>

      {/* Call activity icon - top right */}
      <div style={{ position: 'absolute', top: 5, right: 6, fontSize: 12 }}>
        <Icon name="share" size="small" />
      </div>

      {/* Expand/collapse button - bottom right, only if has calledElement */}
      {hasCalledElement && onToggleExpand && (
        <div
          onClick={handleExpandClick}
          style={{
            position: 'absolute',
            bottom: 4,
            right: 6,
            cursor: 'pointer',
            fontSize: 10,
            color: '#666',
            background: '#f0f0f0',
            borderRadius: 3,
            padding: '1px 4px',
            border: '1px solid #ddd',
            pointerEvents: 'all',
          }}
          title={isExpanded ? 'Collapse sub-workflow' : 'Expand sub-workflow'}
        >
          <Icon name={isExpanded ? 'angle-up' : 'angle-down'} size="small" />
        </div>
      )}

      {/* Label - only show when not expanded (children fill the space) */}
      {!isExpanded && (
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
      )}

      {/* Label when expanded - top banner */}
      {isExpanded && (
        <div
          style={{
            position: 'absolute',
            top: 2,
            left: 24,
            right: 24,
            textAlign: 'center',
            fontSize: 11,
            fontFamily: 'Arial, sans-serif',
            color: COLORS.nodeLabel,
            pointerEvents: 'none',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {data.label}
        </div>
      )}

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

CallActivityNode.displayName = 'CallActivityNode';
