/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { StartEventNode } from './StartEventNode.js';
import { EndEventNode } from './EndEventNode.js';
import { TaskNode } from './TaskNode.js';
import { CallActivityNode } from './CallActivityNode.js';
import { GatewayNode } from './GatewayNode.js';
import { BoundaryEventNode } from './BoundaryEventNode.js';

export const nodeTypes = {
  startEvent: StartEventNode,
  endEvent: EndEventNode,
  bpmnTask: TaskNode,
  callActivity: CallActivityNode,
  gateway: GatewayNode,
  boundaryEvent: BoundaryEventNode,
};

export {
  StartEventNode,
  EndEventNode,
  TaskNode,
  CallActivityNode,
  GatewayNode,
  BoundaryEventNode,
};
