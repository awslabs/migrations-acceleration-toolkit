/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { memo, useCallback, useRef, useMemo, useState } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  useReactFlow,
  useStore,
  type EdgeProps,
  type Edge,
} from '@xyflow/react';
import { useEditorContext } from '../EditorContext.js';
import {
  DOT_RADIUS,
  SNAP,
  buildPath,
  simplifyPath,
  computeEdgePoints,
  adjustRoutingPoints,
  type Point,
} from '../../shared/edge-routing.js';
import { COLORS, STATUS_COLORS } from '../../XyBpmnViewer/nodes/shared.js';

const DEFAULT_COLOR = COLORS.edgeDefault;
const SELECTED_COLOR = STATUS_COLORS.selected.stroke;
const HIT_WIDTH = 20;

interface DragState {
  workingRp: Point[];
  rpIdx0: number;
  rpIdx1: number;
  axis: 'x' | 'y';
  startClient: number;
  startValue0: number;
  startValue1: number;
  zoom: number;
}

export const EditorEdge = memo(
  ({
    id,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    selected,
    label,
    data,
  }: EdgeProps<Edge>) => {
    const { setEdges } = useReactFlow();
    const zoom = useStore((s) => s.transform[2]);
    const { syncEdgeWaypoints, syncLabelPosition } = useEditorContext();
    const dragRef = useRef<DragState | null>(null);
    const labelDragRef = useRef<{
      startX: number;
      startY: number;
      zoom: number;
    } | null>(null);
    const [labelOffset, setLabelOffset] = useState<Point>({ x: 0, y: 0 });

    const storedRp: Point[] = (data as any)?.routingPoints ?? [];

    const adjustedRp = useMemo(
      () => adjustRoutingPoints(storedRp, sourceX, sourceY, targetX, targetY),
      [storedRp, sourceX, sourceY, targetX, targetY],
    );

    const allPoints = useMemo(
      () =>
        computeEdgePoints(
          storedRp,
          sourceX,
          sourceY,
          targetX,
          targetY,
          sourcePosition,
          targetPosition,
        ),
      [
        storedRp,
        sourceX,
        sourceY,
        targetX,
        targetY,
        sourcePosition,
        targetPosition,
      ],
    );

    const edgePath = useMemo(() => buildPath(allPoints), [allPoints]);

    const effectiveRp = useMemo(
      () => (adjustedRp.length > 0 ? adjustedRp : allPoints.slice(1, -1)),
      [adjustedRp, allPoints],
    );

    /* Ref for latest values so drag closures stay fresh */
    const stateRef = useRef({
      effectiveRp,
      allPoints,
      sourceX,
      sourceY,
      targetX,
      targetY,
      zoom,
    });
    stateRef.current = {
      effectiveRp,
      allPoints,
      sourceX,
      sourceY,
      targetX,
      targetY,
      zoom,
    };

    /* ── Drag handler (shared across all segments via data attributes) ── */

    const onSegmentMouseDown = useCallback(
      (e: React.MouseEvent<SVGPathElement>) => {
        e.stopPropagation();
        e.preventDefault();
        document.body.style.userSelect = 'none';

        const {
          effectiveRp: rp,
          allPoints: ap,
          sourceX: sx,
          sourceY: sy,
          targetX: tx,
          targetY: ty,
          zoom: z,
        } = stateRef.current;

        const segIdx = Number(e.currentTarget.dataset.segIdx);
        const axis = e.currentTarget.dataset.axis as 'x' | 'y';
        const numSegments = ap.length - 1;
        const isFirst = segIdx === 0;
        const isLast = segIdx === numSegments - 1;

        // Pre-insert source/target clones for terminal segments so every
        // drag becomes a simple "shift two routing-point coordinates" operation.
        let workingRp = rp.map((p) => ({ ...p }));
        let rpIdx0: number;
        let rpIdx1: number;

        if (isFirst && isLast) {
          // Single-segment edge: insert both endpoints
          workingRp = [
            { x: sx, y: sy },
            { x: tx, y: ty },
          ];
          rpIdx0 = 0;
          rpIdx1 = 1;
        } else if (isFirst) {
          workingRp = [{ x: sx, y: sy }, ...workingRp];
          rpIdx0 = 0;
          rpIdx1 = 1;
        } else if (isLast) {
          workingRp = [...workingRp, { x: tx, y: ty }];
          rpIdx0 = workingRp.length - 2;
          rpIdx1 = workingRp.length - 1;
        } else {
          // Middle segment: endpoints are already routing points
          rpIdx0 = segIdx - 1;
          rpIdx1 = segIdx;
        }

        dragRef.current = {
          workingRp,
          rpIdx0,
          rpIdx1,
          axis,
          startClient: axis === 'x' ? e.clientX : e.clientY,
          startValue0: axis === 'x' ? workingRp[rpIdx0].x : workingRp[rpIdx0].y,
          startValue1: axis === 'x' ? workingRp[rpIdx1].x : workingRp[rpIdx1].y,
          zoom: z,
        };

        const onMouseMove = (ev: MouseEvent) => {
          const drag = dragRef.current;
          if (!drag) return;
          const clientPos = drag.axis === 'x' ? ev.clientX : ev.clientY;
          const delta = (clientPos - drag.startClient) / drag.zoom;

          const newRp = drag.workingRp.map((p) => ({ ...p }));
          if (drag.axis === 'x') {
            newRp[drag.rpIdx0] = {
              ...newRp[drag.rpIdx0],
              x: drag.startValue0 + delta,
            };
            newRp[drag.rpIdx1] = {
              ...newRp[drag.rpIdx1],
              x: drag.startValue1 + delta,
            };
          } else {
            newRp[drag.rpIdx0] = {
              ...newRp[drag.rpIdx0],
              y: drag.startValue0 + delta,
            };
            newRp[drag.rpIdx1] = {
              ...newRp[drag.rpIdx1],
              y: drag.startValue1 + delta,
            };
          }

          setEdges((edges) =>
            edges.map((edge) => {
              if (edge.id !== id) return edge;
              return {
                ...edge,
                data: { ...edge.data, routingPoints: newRp },
              };
            }),
          );
        };

        const onMouseUp = () => {
          dragRef.current = null;
          document.body.style.userSelect = '';

          // Clean up zero-length and collinear segments, then persist to BPMN DI
          const {
            sourceX: sx2,
            sourceY: sy2,
            targetX: tx2,
            targetY: ty2,
          } = stateRef.current;
          const source = { x: sx2, y: sy2 };
          const target = { x: tx2, y: ty2 };
          setEdges((edges) =>
            edges.map((edge) => {
              if (edge.id !== id) return edge;
              const curRp = (edge.data as any)?.routingPoints ?? [];
              const simplified = simplifyPath(curRp, source, target);
              // Write full waypoints [source, ...routing, target] back to bpmn-js
              syncEdgeWaypoints(id, [source, ...simplified, target]);
              return {
                ...edge,
                data: { ...edge.data, routingPoints: simplified },
              };
            }),
          );

          document.removeEventListener('mousemove', onMouseMove);
          document.removeEventListener('mouseup', onMouseUp);
        };

        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
      },
      [id, setEdges],
    );

    /* ── Label drag handler ── */

    const onLabelMouseDown = useCallback(
      (e: React.MouseEvent) => {
        e.stopPropagation();
        e.preventDefault();
        document.body.style.userSelect = 'none';
        labelDragRef.current = {
          startX: e.clientX,
          startY: e.clientY,
          zoom: stateRef.current.zoom,
        };

        const onMouseMove = (ev: MouseEvent) => {
          const drag = labelDragRef.current;
          if (!drag) return;
          setLabelOffset({
            x: (ev.clientX - drag.startX) / drag.zoom,
            y: (ev.clientY - drag.startY) / drag.zoom,
          });
        };

        const onMouseUp = (ev: MouseEvent) => {
          const drag = labelDragRef.current;
          labelDragRef.current = null;
          document.body.style.userSelect = '';
          const dx = drag ? (ev.clientX - drag.startX) / drag.zoom : 0;
          const dy = drag ? (ev.clientY - drag.startY) / drag.zoom : 0;
          setLabelOffset({ x: 0, y: 0 });
          if (Math.abs(dx) > SNAP || Math.abs(dy) > SNAP) {
            syncLabelPosition(id, { x: dx, y: dy });
            setEdges((edges) =>
              edges.map((edge) => {
                if (edge.id !== id) return edge;
                const lp = (edge.data as any)?.labelPosition as
                  | Point
                  | undefined;
                const mid = Math.floor(stateRef.current.allPoints.length / 2);
                const pts = stateRef.current.allPoints;
                const baseX = lp?.x ?? (pts[mid - 1].x + pts[mid].x) / 2;
                const baseY = lp?.y ?? (pts[mid - 1].y + pts[mid].y) / 2;
                return {
                  ...edge,
                  data: {
                    ...edge.data,
                    labelPosition: { x: baseX + dx, y: baseY + dy },
                  },
                };
              }),
            );
          }
          document.removeEventListener('mousemove', onMouseMove);
          document.removeEventListener('mouseup', onMouseUp);
        };

        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
      },
      [id, syncLabelPosition, setEdges],
    );

    /* ── Render ── */

    const color = selected ? SELECTED_COLOR : DEFAULT_COLOR;
    const strokeWidth = selected ? 2 : 1.5;

    const bpmnLabelPos = (data as any)?.labelPosition as Point | undefined;
    const midIdx = Math.floor(allPoints.length / 2);
    const computedLabelX = (allPoints[midIdx - 1].x + allPoints[midIdx].x) / 2;
    const computedLabelY = (allPoints[midIdx - 1].y + allPoints[midIdx].y) / 2;
    const labelX = (bpmnLabelPos?.x ?? computedLabelX) + labelOffset.x;
    const labelY = (bpmnLabelPos?.y ?? computedLabelY) + labelOffset.y;

    return (
      <>
        <BaseEdge
          id={id}
          path={edgePath}
          style={{ stroke: color, strokeWidth, strokeDasharray: '8 4' }}
          className="xy-bpmn-flow-animated"
        />

        {/* Per-segment draggable hit areas with hover highlight */}
        {allPoints.map((p1, i) => {
          if (i >= allPoints.length - 1) return null;
          const p2 = allPoints[i + 1];
          const dx = Math.abs(p2.x - p1.x);
          const dy = Math.abs(p2.y - p1.y);
          if (dx < SNAP && dy < SNAP) return null; // skip zero-length

          const isH = dy < SNAP;
          const cursor = isH ? 'ns-resize' : 'ew-resize';
          const axis = isH ? 'y' : 'x';
          const segPath = `M ${p1.x} ${p1.y} L ${p2.x} ${p2.y}`;

          return (
            <g
              key={`seg-${i}`}
              className="editor-edge-segment-group"
              style={{ cursor }}
            >
              <path
                d={segPath}
                stroke="rgba(125, 42, 232, 0.2)"
                strokeWidth={4}
                fill="none"
                pointerEvents="none"
                className="editor-edge-drag-highlight"
              />
              <path
                d={segPath}
                stroke="transparent"
                strokeWidth={HIT_WIDTH}
                fill="none"
                pointerEvents="stroke"
                data-seg-idx={i}
                data-axis={axis}
                onMouseDown={onSegmentMouseDown}
              />
            </g>
          );
        })}

        <circle cx={sourceX} cy={sourceY} r={DOT_RADIUS} fill={color} />
        <circle cx={targetX} cy={targetY} r={DOT_RADIUS} fill={color} />

        {label && (
          <EdgeLabelRenderer>
            <div
              className="nodrag nopan"
              onMouseDown={onLabelMouseDown}
              style={{
                position: 'absolute',
                transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
                fontSize: 11,
                fontFamily: 'Arial, sans-serif',
                color: COLORS.labelText,
                background: 'rgba(255, 255, 255, 0.9)',
                padding: '2px 4px',
                borderRadius: 3,
                pointerEvents: 'all',
                maxWidth: 120,
                textAlign: 'center',
                lineHeight: 1.2,
                cursor: 'grab',
              }}
            >
              {label}
            </div>
          </EdgeLabelRenderer>
        )}
      </>
    );
  },
);

EditorEdge.displayName = 'EditorEdge';
