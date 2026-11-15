/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { Node, Edge } from '@xyflow/react';

export type ElementExecutionStatus =
  | 'completed'
  | 'active'
  | 'waiting'
  | 'failed'
  | null;

export interface InputOutputMapping {
  name: string;
  type: 'input' | 'output';
  source: string;
  value: unknown;
  target?: string;
}

export interface CallActivityInputMapping {
  source: string;
  target: string;
  isExpression: boolean;
}

export interface CallActivityOutputMapping {
  source: string;
  target: string;
}

export interface CalledElement {
  workflowName: string;
  versionId: string;
}

export interface BpmnElementMetadata {
  id: string;
  name?: string;
  bpmnType: string;
  implementation?: string;
  documentation?: string;
  conditionExpression?: string;
  calledElement?: CalledElement;
  inputMappings: InputOutputMapping[];
  outputMappings: InputOutputMapping[];
  callActivityInputMappings?: CallActivityInputMapping[];
  callActivityOutputMappings?: CallActivityOutputMapping[];
  messageRef?: string;
  attachedToRef?: string;
}

export interface BpmnNodeData {
  label: string;
  bpmnType: string;
  metadata: BpmnElementMetadata;
  executionStatus: ElementExecutionStatus;
  /** Whether an execution context exists (false = static workflow view) */
  hasExecution: boolean;
  isSelected: boolean;
  [key: string]: unknown;
}

export interface BpmnEdgeData {
  label?: string;
  labelPosition?: { x: number; y: number };
  metadata: BpmnElementMetadata;
  executionStatus: ElementExecutionStatus;
  /** Whether an execution context exists (false = static workflow view) */
  hasExecution: boolean;
  waypoints: Array<{ x: number; y: number }>;
  [key: string]: unknown;
}

export type BpmnNode = Node<BpmnNodeData>;
export type BpmnEdge = Edge<BpmnEdgeData>;

export interface ExecutionItem {
  id: string;
  elementId: string;
  name?: string;
  type: string;
  status: 'enter' | 'start' | 'end' | 'wait' | 'error' | 'terminated';
  startedAt?: string;
  endedAt?: string;
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  error?: string;
  taskToken?: string;
  engineName?: string;
  extensionSlot?: string;
  childInstanceId?: string;
  calledWorkflowId?: string;
  calledWorkflowVersion?: string;
}

export interface ExecutionState {
  instanceId: string;
  workflowId: string;
  workflowVersion: string;
  status: 'running' | 'end' | 'terminated' | 'wait';
  data: Record<string, unknown>;
  items: ExecutionItem[];
  startedAt: string;
  endedAt?: string;
}

export interface BpmnParseResult {
  nodes: BpmnNode[];
  edges: BpmnEdge[];
  metadataMap: Map<string, BpmnElementMetadata>;
}
