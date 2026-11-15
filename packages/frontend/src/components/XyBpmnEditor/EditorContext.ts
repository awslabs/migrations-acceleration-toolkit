/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { createContext, useContext } from 'react';

export interface EditorContextValue {
  /** Write waypoints [source, ...routing, target] back to bpmn-js DI. */
  syncEdgeWaypoints: (
    edgeId: string,
    waypoints: Array<{ x: number; y: number }>,
  ) => void;
  /** Move a connection's label shape by delta {x, y} in bpmn-js. */
  syncLabelPosition: (edgeId: string, delta: { x: number; y: number }) => void;
}

export const EditorContext = createContext<EditorContextValue>({
  syncEdgeWaypoints: () => {},
  syncLabelPosition: () => {},
});

export const useEditorContext = () => useContext(EditorContext);
