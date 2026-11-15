/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { EditorStartEventNode } from './EditorStartEventNode.js';
import { EditorEndEventNode } from './EditorEndEventNode.js';
import { EditorTaskNode } from './EditorTaskNode.js';
import { EditorCallActivityNode } from './EditorCallActivityNode.js';
import { EditorGatewayNode } from './EditorGatewayNode.js';
import { EditorBoundaryEventNode } from './EditorBoundaryEventNode.js';

export const editorNodeTypes = {
  startEvent: EditorStartEventNode,
  endEvent: EditorEndEventNode,
  bpmnTask: EditorTaskNode,
  callActivity: EditorCallActivityNode,
  gateway: EditorGatewayNode,
  boundaryEvent: EditorBoundaryEventNode,
};
