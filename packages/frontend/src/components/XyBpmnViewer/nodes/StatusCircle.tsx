/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { memo } from 'react';
import type { ElementExecutionStatus } from '../types.js';
import { STATUS_COLORS } from './shared.js';

interface StatusCircleProps {
  status: ElementExecutionStatus;
  size?: number;
}

/**
 * GitHub-Actions-style status indicator circle.
 * - Not started (null): grey circle-within-circle
 * - Completed: green filled circle-within-circle
 * - Active/waiting: coloured with spinning partial arc
 * - Failed: red filled circle-within-circle
 */
export const StatusCircle = memo(({ status, size = 14 }: StatusCircleProps) => {
  const half = size / 2;
  const outerR = half - 1;
  const innerR = outerR * 0.5;
  // Both active and waiting use blue for the spinner
  const color =
    status === 'waiting'
      ? STATUS_COLORS.active.stroke
      : status
        ? STATUS_COLORS[status].stroke
        : STATUS_COLORS.default.stroke;
  const isSpinning = status === 'active' || status === 'waiting';

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      style={{ display: 'block' }}
    >
      {isSpinning ? (
        /* Spinning state: outer ring at half opacity + inner filled + spinning arc */
        <>
          <circle
            cx={half}
            cy={half}
            r={outerR}
            fill="none"
            stroke={color}
            strokeWidth={1.5}
            opacity={0.35}
          />
          <circle cx={half} cy={half} r={innerR} fill={color} />
          <path
            d={`M ${half} ${half - outerR} A ${outerR} ${outerR} 0 0 1 ${half + outerR} ${half}`}
            fill="none"
            stroke={color}
            strokeWidth={1.5}
            strokeLinecap="round"
            style={{
              transformOrigin: `${half}px ${half}px`,
              animation: 'xyBpmnSpin 1s linear infinite',
            }}
          />
        </>
      ) : (
        /* Static state: outer ring + inner filled circle */
        <>
          <circle
            cx={half}
            cy={half}
            r={outerR}
            fill="none"
            stroke={color}
            strokeWidth={1.5}
          />
          <circle cx={half} cy={half} r={innerR} fill={color} />
        </>
      )}
    </svg>
  );
});

StatusCircle.displayName = 'StatusCircle';
