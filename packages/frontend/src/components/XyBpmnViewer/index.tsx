/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect, useRef, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  useReactFlow,
  useNodesState,
  useEdgesState,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { parseBpmnXml } from './bpmn-to-xyflow.js';
import { nodeTypes } from './nodes/index.js';
import { edgeTypes } from './edges/index.js';
import type {
  BpmnNode,
  BpmnEdge,
  BpmnElementMetadata,
  BpmnParseResult,
  ElementExecutionStatus,
} from './types.js';
import { STATUS_COLORS, COLORS, Z_INDEX } from './nodes/shared.js';
import { useCallActivityExpansion } from './useCallActivityExpansion.js';
import { BpmnIoWatermark } from '../shared/BpmnIoWatermark.js';
import './styles.css';

interface ExecutionItem {
  id: string;
  elementId: string;
  name?: string;
  type: string;
  status: 'enter' | 'start' | 'end' | 'wait' | 'error' | 'terminated';
  startedAt?: string;
  endedAt?: string;
  childInstanceId?: string;
  calledWorkflowId?: string;
  calledWorkflowVersion?: string;
}

interface ViewerExecutionState {
  instanceId: string;
  status: string;
  tokens?: Array<{
    currentNode?: string;
    status: string;
  }>;
  data: Record<string, unknown>;
  items?: ExecutionItem[];
}

interface XyBpmnViewerProps {
  xml: string;
  onError?: (error: Error) => void;
  onViewerReady?: (metadataMap: Map<string, BpmnElementMetadata>) => void;
  executionState?: ViewerExecutionState;
  onElementSelect?: (elementId: string | null) => void;
  selectedElementId?: string | null;
  /** Callback to fetch sub-workflow XML for CallActivity expansion. Return the XML string. */
  onFetchSubWorkflow?: (
    workflowName: string,
    versionId: string,
  ) => Promise<string | null>;
}

/** SVG dot marker definitions for each status color (both ends of edges) */
function EdgeMarkerDefs() {
  const markers = [
    { id: 'default', color: COLORS.edgeDefault },
    { id: 'completed', color: STATUS_COLORS.completed.stroke },
    { id: 'active', color: STATUS_COLORS.active.stroke },
    { id: 'waiting', color: STATUS_COLORS.waiting.stroke },
    { id: 'failed', color: STATUS_COLORS.failed.stroke },
    { id: 'selected', color: STATUS_COLORS.selected.stroke },
  ];

  return (
    <svg style={{ position: 'absolute', width: 0, height: 0 }}>
      <defs>
        {markers.map(({ id, color }) => (
          <marker
            key={id}
            id={`xy-bpmn-dot-${id}`}
            viewBox="0 0 10 10"
            refX="5"
            refY="5"
            markerWidth="8"
            markerHeight="8"
            markerUnits="userSpaceOnUse"
          >
            <circle cx="5" cy="5" r="4" fill={color} />
          </marker>
        ))}
      </defs>
    </svg>
  );
}

/**
 * Compute execution status for each element from the execution state.
 * Returns a map of elementId -> status.
 */
function computeExecutionStatuses(
  executionState: ViewerExecutionState | undefined,
): Map<string, ElementExecutionStatus> {
  const statusMap = new Map<string, ElementExecutionStatus>();
  if (!executionState) return statusMap;

  // Build from items array
  if (executionState.items && executionState.items.length > 0) {
    for (const item of executionState.items) {
      const elementId = item.elementId;
      if (!elementId) continue;

      if (item.status === 'end') {
        statusMap.set(elementId, 'completed');
      } else if (item.status === 'wait') {
        statusMap.set(elementId, 'waiting');
      } else if (item.status === 'start' || item.status === 'enter') {
        statusMap.set(elementId, 'active');
      } else if (item.status === 'error' || item.status === 'terminated') {
        statusMap.set(elementId, 'failed');
      }
    }
  }

  // Also check current nodes from tokens
  if (executionState.tokens) {
    for (const token of executionState.tokens) {
      if (token.currentNode && token.status === 'running') {
        statusMap.set(token.currentNode, 'active');
      }
    }
  }

  return statusMap;
}

/** Inner component that has access to useReactFlow */
function XyBpmnViewerInner({
  xml,
  onError,
  onViewerReady,
  executionState,
  onElementSelect,
  selectedElementId,
  onFetchSubWorkflow,
}: XyBpmnViewerProps) {
  const { t } = useTranslation('bpmn-viewer');
  const { fitView } = useReactFlow();
  const [nodes, setNodes, defaultOnNodesChange] = useNodesState<BpmnNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<BpmnEdge>([]);

  // Wrap onNodesChange to preserve boundary event z-index after selection changes
  const onNodesChange = useCallback(
    (changes: any) => {
      defaultOnNodesChange(changes);
      // After xyflow processes changes (e.g. selection raising z-index),
      // ensure boundary events stay on top
      setNodes((nds) =>
        nds.map((n) =>
          n.data.bpmnType === 'bpmn:BoundaryEvent' &&
          n.zIndex !== Z_INDEX.boundaryEvent
            ? { ...n, zIndex: Z_INDEX.boundaryEvent }
            : n,
        ),
      );
    },
    [defaultOnNodesChange, setNodes],
  );
  const [isReady, setIsReady] = useState(false);
  const parseResultRef = useRef<BpmnParseResult | null>(null);
  const onViewerReadyRef = useRef(onViewerReady);
  onViewerReadyRef.current = onViewerReady;

  // CallActivity expansion
  const { expandCallActivity, collapseCallActivity, isExpanded } =
    useCallActivityExpansion();

  const handleToggleExpand = useCallback(
    async (callActivityId: string) => {
      if (isExpanded(callActivityId)) {
        // Collapse
        setNodes((currentNodes) => {
          const result = collapseCallActivity(callActivityId, currentNodes, []);
          return result.nodes;
        });
        setEdges((currentEdges) => {
          const result = collapseCallActivity(callActivityId, [], currentEdges);
          return result.edges;
        });
      } else {
        // Expand - need to fetch sub-workflow XML
        const metadata =
          parseResultRef.current?.metadataMap.get(callActivityId);
        if (!metadata?.calledElement || !onFetchSubWorkflow) return;
        const subXml = await onFetchSubWorkflow(
          metadata.calledElement.workflowName,
          metadata.calledElement.versionId,
        );
        if (!subXml) return;

        const result = await expandCallActivity(
          callActivityId,
          subXml,
          nodes,
          edges,
        );
        setNodes(result.nodes);
        setEdges(result.edges);
      }
    },
    [
      nodes,
      edges,
      setNodes,
      setEdges,
      expandCallActivity,
      collapseCallActivity,
      isExpanded,
      onFetchSubWorkflow,
    ],
  );

  // Parse BPMN XML when it changes
  useEffect(() => {
    if (!xml) return;
    setIsReady(false);

    parseBpmnXml(xml)
      .then((result) => {
        parseResultRef.current = result;
        setNodes(result.nodes);
        setEdges(result.edges);
        setIsReady(true);
        onViewerReadyRef.current?.(result.metadataMap);
      })
      .catch((err) => {
        console.error('Error parsing BPMN XML:', err);
        onError?.(err);
      });
  }, [xml, onError, setNodes, setEdges]);

  // Fit view once nodes are loaded
  useEffect(() => {
    if (!isReady || nodes.length === 0) return;
    // Small delay to let React render the nodes before fitting
    const timer = setTimeout(() => fitView({ padding: 0.1 }), 50);
    return () => clearTimeout(timer);
  }, [isReady, nodes.length, fitView]);

  // Apply execution state + selection to nodes and edges
  useEffect(() => {
    if (!isReady || !parseResultRef.current) return;

    const statusMap = computeExecutionStatuses(executionState);
    const hasExecution = !!executionState;

    setNodes((currentNodes) =>
      currentNodes.map((node) => {
        const status = statusMap.get(node.id) || null;
        const isSelected = node.id === selectedElementId;
        if (
          node.data.executionStatus === status &&
          node.data.isSelected === isSelected &&
          node.data.hasExecution === hasExecution
        ) {
          return node; // No change needed
        }
        return {
          ...node,
          data: {
            ...node.data,
            executionStatus: status,
            hasExecution,
            isSelected,
            // Inject expand callback for CallActivity nodes
            ...(node.data.bpmnType === 'bpmn:CallActivity' && onFetchSubWorkflow
              ? { onToggleExpand: handleToggleExpand }
              : {}),
            // Pass child execution info for CallActivity nodes from instance data metadata
            ...(node.data.bpmnType === 'bpmn:CallActivity' &&
            executionState?.data
              ? (() => {
                  const elemData = executionState.data[node.id] as
                    | Record<string, unknown>
                    | undefined;
                  const metadata = elemData?.$metadata as
                    | Record<string, unknown>
                    | undefined;
                  return metadata
                    ? {
                        childInstanceId: metadata.childInstanceId as
                          | string
                          | undefined,
                        calledWorkflowId: metadata.calledWorkflowId as
                          | string
                          | undefined,
                        calledWorkflowVersion:
                          metadata.calledWorkflowVersion as string | undefined,
                      }
                    : {};
                })()
              : {}),
          },
        };
      }),
    );

    setEdges((currentEdges) =>
      currentEdges.map((edge) => {
        if (!edge.data) return edge;
        const status = statusMap.get(edge.id) || null;
        const isSelected = edge.id === selectedElementId;
        if (
          edge.data.executionStatus === status &&
          edge.selected === isSelected &&
          edge.data.hasExecution === hasExecution
        ) {
          return edge;
        }
        return {
          ...edge,
          selected: isSelected,
          data: {
            ...edge.data,
            executionStatus: status,
            hasExecution,
          },
        };
      }),
    );
  }, [
    executionState,
    selectedElementId,
    isReady,
    setNodes,
    setEdges,
    handleToggleExpand,
    onFetchSubWorkflow,
  ]);

  const handleNodeClick = useCallback(
    (_: React.MouseEvent, node: BpmnNode) => {
      onElementSelect?.(node.id);
    },
    [onElementSelect],
  );

  const handleEdgeClick = useCallback(
    (_: React.MouseEvent, edge: BpmnEdge) => {
      onElementSelect?.(edge.id);
    },
    [onElementSelect],
  );

  const handlePaneClick = useCallback(() => {
    onElementSelect?.(null);
  }, [onElementSelect]);

  return (
    <div className="xy-bpmn-viewer-container">
      <EdgeMarkerDefs />
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodeClick={handleNodeClick}
        onEdgeClick={handleEdgeClick}
        onPaneClick={handlePaneClick}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={true}
        panOnDrag={true}
        zoomOnScroll={true}
        fitView
        fitViewOptions={{ padding: 0.1 }}
        minZoom={0.1}
        maxZoom={2}
        proOptions={{ hideAttribution: true }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={16}
          size={1}
          color="#ddd"
        />
      </ReactFlow>
      <BpmnIoWatermark />
      {!isReady && xml && (
        <div className="xy-bpmn-viewer-loading">{t('loading.diagram')}</div>
      )}
    </div>
  );
}

export function XyBpmnViewer(props: XyBpmnViewerProps) {
  return (
    <ReactFlowProvider>
      <XyBpmnViewerInner {...props} />
    </ReactFlowProvider>
  );
}

export default XyBpmnViewer;

// Re-export types for consumers
export type {
  BpmnElementMetadata,
  BpmnNodeData,
  BpmnEdgeData,
  ElementExecutionStatus,
} from './types.js';
