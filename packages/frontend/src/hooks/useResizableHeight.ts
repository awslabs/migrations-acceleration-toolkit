/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useState, useCallback, useRef } from 'react';

/**
 * Hook to provide vertical resize-by-drag behaviour.
 *
 * Returns the current height, a mouseDown handler for the drag handle,
 * and a React element style for the resize handle bar.
 */
export function useResizableHeight(defaultHeight: number, minHeight = 150) {
  const [height, setHeight] = useState(defaultHeight);
  const resizeRef = useRef<{ startY: number; startHeight: number } | null>(
    null,
  );

  const onResizeMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      resizeRef.current = { startY: e.clientY, startHeight: height };

      const handleMouseMove = (moveEvent: MouseEvent) => {
        if (!resizeRef.current) return;
        const delta = moveEvent.clientY - resizeRef.current.startY;
        const newHeight = Math.max(
          minHeight,
          resizeRef.current.startHeight + delta,
        );
        setHeight(newHeight);
      };

      const handleMouseUp = () => {
        resizeRef.current = null;
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
      };

      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
    },
    [height, minHeight],
  );

  return { height, onResizeMouseDown };
}

/** Inline styles for the resize handle bar */
export const resizeHandleStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'center',
  alignItems: 'center',
  height: '16px',
  cursor: 'row-resize',
  userSelect: 'none',
  borderTop: '1px solid var(--color-border-divider-default, #e9ebed)',
};

/** Inline styles for the "⋯" icon inside the handle */
export const resizeHandleIconStyle: React.CSSProperties = {
  fontSize: '16px',
  lineHeight: 1,
  color: 'var(--color-text-body-secondary, #5f6b7a)',
  letterSpacing: '2px',
};
