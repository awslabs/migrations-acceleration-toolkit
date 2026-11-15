/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { Position } from '@xyflow/react';

export interface Point {
  x: number;
  y: number;
}

export const CORNER_RADIUS = 5;
export const DOT_RADIUS = 4;
export const SNAP = 0.5;

export function generateDefaultPath(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  sourcePos: Position,
  targetPos: Position,
): Point[] {
  const isSourceH = sourcePos === Position.Left || sourcePos === Position.Right;
  const isTargetH = targetPos === Position.Left || targetPos === Position.Right;
  const S = { x: sx, y: sy };
  const T = { x: tx, y: ty };

  if (isSourceH && isTargetH) {
    const midX = (sx + tx) / 2;
    return [S, { x: midX, y: sy }, { x: midX, y: ty }, T];
  }
  if (!isSourceH && !isTargetH) {
    const midY = (sy + ty) / 2;
    return [S, { x: sx, y: midY }, { x: tx, y: midY }, T];
  }
  if (isSourceH) {
    return [S, { x: tx, y: sy }, T];
  }
  return [S, { x: sx, y: ty }, T];
}

export function buildPath(points: Point[]): string {
  if (points.length < 2) return '';
  const r = CORNER_RADIUS;
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const len1 = Math.sqrt(dx1 * dx1 + dy1 * dy1);
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.sqrt(dx2 * dx2 + dy2 * dy2);
    const cr = Math.min(r, len1 / 2, len2 / 2);
    if (cr > 0.5 && len1 > 0 && len2 > 0) {
      d += ` L ${curr.x - (dx1 / len1) * cr} ${curr.y - (dy1 / len1) * cr}`;
      d += ` Q ${curr.x} ${curr.y} ${curr.x + (dx2 / len2) * cr} ${curr.y + (dy2 / len2) * cr}`;
    } else {
      d += ` L ${curr.x} ${curr.y}`;
    }
  }
  d += ` L ${points[points.length - 1].x} ${points[points.length - 1].y}`;
  return d;
}

export function simplifyPath(
  rp: Point[],
  source: Point,
  target: Point,
): Point[] {
  if (rp.length === 0) return rp;
  const all = [source, ...rp, target];

  let cleaned: Point[] = [all[0]];
  for (let i = 1; i < all.length; i++) {
    const prev = cleaned[cleaned.length - 1];
    if (
      Math.abs(all[i].x - prev.x) > SNAP ||
      Math.abs(all[i].y - prev.y) > SNAP
    ) {
      cleaned.push(all[i]);
    }
  }
  const last = cleaned[cleaned.length - 1];
  const tgt = all[all.length - 1];
  if (Math.abs(last.x - tgt.x) > SNAP || Math.abs(last.y - tgt.y) > SNAP) {
    cleaned.push(tgt);
  }

  if (cleaned.length > 2) {
    const result: Point[] = [cleaned[0]];
    for (let i = 1; i < cleaned.length - 1; i++) {
      const prev = result[result.length - 1];
      const curr = cleaned[i];
      const next = cleaned[i + 1];
      const collinearX =
        Math.abs(prev.x - curr.x) < SNAP && Math.abs(curr.x - next.x) < SNAP;
      const collinearY =
        Math.abs(prev.y - curr.y) < SNAP && Math.abs(curr.y - next.y) < SNAP;
      if (!collinearX && !collinearY) {
        result.push(curr);
      }
    }
    result.push(cleaned[cleaned.length - 1]);
    cleaned = result;
  }

  return cleaned.slice(1, -1);
}

/**
 * Snap first/last routing point so the connection to source/target
 * stays orthogonal when nodes move.
 */
export function adjustRoutingPoints(
  storedRp: Point[],
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
): Point[] {
  if (storedRp.length === 0) return storedRp;
  const rp = storedRp.map((p) => ({ ...p }));
  const dx0 = Math.abs(rp[0].x - sourceX);
  const dy0 = Math.abs(rp[0].y - sourceY);
  if (dx0 > SNAP && dy0 > SNAP) {
    if (dx0 <= dy0) rp[0] = { ...rp[0], x: sourceX };
    else rp[0] = { ...rp[0], y: sourceY };
  }
  const n = rp.length - 1;
  const dxN = Math.abs(rp[n].x - targetX);
  const dyN = Math.abs(rp[n].y - targetY);
  if (dxN > SNAP && dyN > SNAP) {
    if (dxN <= dyN) rp[n] = { ...rp[n], x: targetX };
    else rp[n] = { ...rp[n], y: targetY };
  }
  return rp;
}

/**
 * Compute the full set of points for an edge, given routing points
 * (from waypoints or drag state) and source/target positions.
 */
export function computeEdgePoints(
  routingPoints: Point[],
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  sourcePosition: Position,
  targetPosition: Position,
): Point[] {
  const adjusted = adjustRoutingPoints(
    routingPoints,
    sourceX,
    sourceY,
    targetX,
    targetY,
  );
  if (adjusted.length > 0) {
    return [
      { x: sourceX, y: sourceY },
      ...adjusted,
      { x: targetX, y: targetY },
    ];
  }
  return generateDefaultPath(
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  );
}

/**
 * Extract routing points from BPMN DI waypoints.
 * Routing points are the intermediate bend points (everything except first/last).
 */
export function waypointsToRoutingPoints(
  waypoints: Array<{ x: number; y: number }> | undefined,
): Point[] {
  if (!waypoints || waypoints.length <= 2) return [];
  return waypoints.slice(1, -1);
}
