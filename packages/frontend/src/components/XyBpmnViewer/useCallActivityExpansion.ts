/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Hook for expanding/collapsing CallActivity nodes to show sub-workflows inline.
 *
 * When a CallActivity is expanded:
 * 1. Fetches the sub-workflow XML
 * 2. Parses it into child nodes/edges
 * 3. Positions children inside the expanded CallActivity (as a group node)
 * 4. Pushes surrounding nodes to avoid overlaps (collision detection)
 */

import { useCallback, useRef } from 'react';
import { parseBpmnXml } from './bpmn-to-xyflow.js';
import type { BpmnNode, BpmnEdge } from './types.js';

const EXPANSION_PADDING = 40;
const CHILD_OFFSET_X = 20;
const CHILD_OFFSET_Y = 30;

interface ExpandedState {
  /** Original CallActivity node dimensions before expansion */
  originalWidth: number;
  originalHeight: number;
  /** IDs of child nodes added for this expansion */
  childNodeIds: string[];
  /** IDs of child edges added for this expansion */
  childEdgeIds: string[];
}

interface UseCallActivityExpansionResult {
  expandCallActivity: (
    callActivityId: string,
    subWorkflowXml: string,
    currentNodes: BpmnNode[],
    currentEdges: BpmnEdge[],
  ) => Promise<{ nodes: BpmnNode[]; edges: BpmnEdge[] }>;
  collapseCallActivity: (
    callActivityId: string,
    currentNodes: BpmnNode[],
    currentEdges: BpmnEdge[],
  ) => { nodes: BpmnNode[]; edges: BpmnEdge[] };
  isExpanded: (callActivityId: string) => boolean;
}

export function useCallActivityExpansion(): UseCallActivityExpansionResult {
  const expandedMap = useRef(new Map<string, ExpandedState>());

  const expandCallActivity = useCallback(
    async (
      callActivityId: string,
      subWorkflowXml: string,
      currentNodes: BpmnNode[],
      currentEdges: BpmnEdge[],
    ): Promise<{ nodes: BpmnNode[]; edges: BpmnEdge[] }> => {
      // Already expanded
      if (expandedMap.current.has(callActivityId)) {
        return { nodes: currentNodes, edges: currentEdges };
      }

      // Parse sub-workflow
      const subResult = await parseBpmnXml(subWorkflowXml);

      // Find the CallActivity node
      const caNode = currentNodes.find((n) => n.id === callActivityId);
      if (!caNode) return { nodes: currentNodes, edges: currentEdges };

      const originalWidth = caNode.width ?? 100;
      const originalHeight = caNode.height ?? 80;

      // Calculate bounding box of sub-workflow nodes
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const node of subResult.nodes) {
        const w = node.width ?? 100;
        const h = node.height ?? 80;
        minX = Math.min(minX, node.position.x);
        minY = Math.min(minY, node.position.y);
        maxX = Math.max(maxX, node.position.x + w);
        maxY = Math.max(maxY, node.position.y + h);
      }

      const subWidth = maxX - minX;
      const subHeight = maxY - minY;

      // Calculate expanded CallActivity dimensions
      const expandedWidth =
        subWidth + CHILD_OFFSET_X * 2 + EXPANSION_PADDING * 2;
      const expandedHeight =
        subHeight + CHILD_OFFSET_Y * 2 + EXPANSION_PADDING * 2;

      // Create child nodes with positions relative to the CallActivity
      const childNodeIds: string[] = [];
      const childEdgeIds: string[] = [];
      const childNodes: BpmnNode[] = subResult.nodes.map((node) => {
        const childId = `${callActivityId}__${node.id}`;
        childNodeIds.push(childId);
        return {
          ...node,
          id: childId,
          parentId: callActivityId,
          extent: 'parent' as const,
          position: {
            x: node.position.x - minX + CHILD_OFFSET_X + EXPANSION_PADDING,
            y: node.position.y - minY + CHILD_OFFSET_Y + EXPANSION_PADDING,
          },
          draggable: false,
          data: {
            ...node.data,
            label: node.data.label,
          },
        };
      });

      // Create child edges with remapped source/target IDs
      const childEdges: BpmnEdge[] = subResult.edges.map((edge) => {
        const childId = `${callActivityId}__${edge.id}`;
        childEdgeIds.push(childId);
        return {
          ...edge,
          id: childId,
          source: `${callActivityId}__${edge.source}`,
          target: `${callActivityId}__${edge.target}`,
          data: edge.data
            ? {
                ...edge.data,
                // Remap waypoints to be relative to the CallActivity
                waypoints: edge.data.waypoints.map((wp) => ({
                  x:
                    wp.x -
                    minX +
                    CHILD_OFFSET_X +
                    EXPANSION_PADDING +
                    caNode.position.x,
                  y:
                    wp.y -
                    minY +
                    CHILD_OFFSET_Y +
                    EXPANSION_PADDING +
                    caNode.position.y,
                })),
                labelPosition: edge.data.labelPosition
                  ? {
                      x:
                        edge.data.labelPosition.x -
                        minX +
                        CHILD_OFFSET_X +
                        EXPANSION_PADDING +
                        caNode.position.x,
                      y:
                        edge.data.labelPosition.y -
                        minY +
                        CHILD_OFFSET_Y +
                        EXPANSION_PADDING +
                        caNode.position.y,
                    }
                  : undefined,
              }
            : undefined,
        };
      });

      // Save expansion state
      expandedMap.current.set(callActivityId, {
        originalWidth,
        originalHeight,
        childNodeIds,
        childEdgeIds,
      });

      // Push surrounding nodes that overlap with the expanded area
      const expandDeltaX = expandedWidth - originalWidth;
      const expandDeltaY = expandedHeight - originalHeight;
      const caRight = caNode.position.x + expandedWidth;
      const caBottom = caNode.position.y + expandedHeight;

      const updatedNodes = currentNodes.map((node) => {
        if (node.id === callActivityId) {
          return {
            ...node,
            width: expandedWidth,
            height: expandedHeight,
            style: {
              ...((node.style as any) || {}),
              width: expandedWidth,
              height: expandedHeight,
            },
            data: {
              ...node.data,
              isExpanded: true,
            },
          };
        }

        // Push nodes to the right if they overlap horizontally
        if (
          node.position.x > caNode.position.x &&
          node.position.y < caBottom &&
          node.position.y + (node.height ?? 80) > caNode.position.y
        ) {
          return {
            ...node,
            position: {
              ...node.position,
              x: node.position.x + expandDeltaX,
            },
          };
        }

        // Push nodes down if they overlap vertically
        if (
          node.position.y > caNode.position.y &&
          node.position.x < caRight &&
          node.position.x + (node.width ?? 100) > caNode.position.x
        ) {
          return {
            ...node,
            position: {
              ...node.position,
              y: node.position.y + expandDeltaY,
            },
          };
        }

        return node;
      });

      return {
        nodes: [...updatedNodes, ...childNodes],
        edges: [...currentEdges, ...childEdges],
      };
    },
    [],
  );

  const collapseCallActivity = useCallback(
    (
      callActivityId: string,
      currentNodes: BpmnNode[],
      currentEdges: BpmnEdge[],
    ): { nodes: BpmnNode[]; edges: BpmnEdge[] } => {
      const state = expandedMap.current.get(callActivityId);
      if (!state) return { nodes: currentNodes, edges: currentEdges };

      // Remove child nodes and edges
      const childNodeSet = new Set(state.childNodeIds);
      const childEdgeSet = new Set(state.childEdgeIds);

      const nodes = currentNodes
        .filter((n) => !childNodeSet.has(n.id))
        .map((n) => {
          if (n.id === callActivityId) {
            return {
              ...n,
              width: state.originalWidth,
              height: state.originalHeight,
              style: {
                ...((n.style as any) || {}),
                width: state.originalWidth,
                height: state.originalHeight,
              },
              data: {
                ...n.data,
                isExpanded: false,
              },
            };
          }
          return n;
        });

      const edges = currentEdges.filter((e) => !childEdgeSet.has(e.id));

      expandedMap.current.delete(callActivityId);
      return { nodes, edges };
    },
    [],
  );

  const isExpanded = useCallback(
    (callActivityId: string) => expandedMap.current.has(callActivityId),
    [],
  );

  return { expandCallActivity, collapseCallActivity, isExpanded };
}
