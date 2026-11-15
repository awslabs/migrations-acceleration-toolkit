/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { memo } from 'react';
import { COLORS } from '../XyBpmnViewer/nodes/shared.js';

const ICON_COLOR = COLORS.iconDefault;

/** Caution triangle with exclamation mark — used for error boundary events */
export const CautionIcon = memo(() => (
  <g>
    <path
      d="M18 10l-7 12h14L18 10z"
      fill="none"
      stroke={ICON_COLOR}
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
    <line
      x1="18"
      y1="15"
      x2="18"
      y2="19"
      stroke={ICON_COLOR}
      strokeWidth="1.5"
      strokeLinecap="round"
    />
    <circle cx="18" cy="21" r="0.8" fill={ICON_COLOR} />
  </g>
));
CautionIcon.displayName = 'CautionIcon';

/** X marker for exclusive gateway */
export const ExclusiveGatewayMarker = memo(({ color }: { color: string }) => (
  <g>
    <line x1={17} y1={17} x2={33} y2={33} stroke={color} strokeWidth={2} />
    <line x1={33} y1={17} x2={17} y2={33} stroke={color} strokeWidth={2} />
  </g>
));
ExclusiveGatewayMarker.displayName = 'ExclusiveGatewayMarker';

/** + marker for parallel gateway */
export const ParallelGatewayMarker = memo(
  ({ color, center }: { color: string; center: number }) => (
    <g>
      <line
        x1={center}
        y1={15}
        x2={center}
        y2={35}
        stroke={color}
        strokeWidth={2}
      />
      <line
        x1={15}
        y1={center}
        x2={35}
        y2={center}
        stroke={color}
        strokeWidth={2}
      />
    </g>
  ),
);
ParallelGatewayMarker.displayName = 'ParallelGatewayMarker';

/** Circle marker for inclusive gateway */
export const InclusiveGatewayMarker = memo(
  ({ color, center }: { color: string; center: number }) => (
    <circle
      cx={center}
      cy={center}
      r={10}
      fill="none"
      stroke={color}
      strokeWidth={2}
    />
  ),
);
InclusiveGatewayMarker.displayName = 'InclusiveGatewayMarker';
