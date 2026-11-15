/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * BPMN XML parsing utilities using bpmn-moddle.
 *
 * Provides structured access to BPMN elements without brittle regex parsing.
 */
import BpmnModdle from 'bpmn-moddle';

type Definitions = BpmnModdle.Definitions;
type FlowElement = BpmnModdle.FlowElement;
type Process = BpmnModdle.Process;
type ReceiveTask = BpmnModdle.ReceiveTask;
type SendTask = BpmnModdle.SendTask;

const moddle = new BpmnModdle();

/**
 * Extract all flow elements from all processes in a BPMN XML string.
 */
async function getFlowElements(bpmnXml: string): Promise<FlowElement[]> {
  const { rootElement } = await moddle.fromXML(bpmnXml);
  const definitions = rootElement as Definitions;
  const flowElements: FlowElement[] = [];

  for (const rootEl of definitions.rootElements ?? []) {
    if (rootEl.$type === 'bpmn:Process') {
      const process = rootEl as Process;
      for (const flowElement of process.flowElements ?? []) {
        flowElements.push(flowElement);
      }
    }
  }

  return flowElements;
}

/**
 * Find all receive task element IDs that reference a specific message ID.
 *
 * @param bpmnXml - The BPMN 2.0 XML source string
 * @param messageId - The message ID to match against messageRef
 * @returns Set of element IDs for matching receive tasks
 */
export async function findReceiveTasksByMessageId(
  bpmnXml: string,
  messageId: string,
): Promise<Set<string>> {
  const flowElements = await getFlowElements(bpmnXml);
  const matchingElementIds = new Set<string>();

  for (const el of flowElements) {
    if (el.$type === 'bpmn:ReceiveTask') {
      const receiveTask = el as ReceiveTask;
      if (receiveTask.messageRef?.id === messageId) {
        matchingElementIds.add(receiveTask.id);
      }
    }
  }

  return matchingElementIds;
}

/**
 * Build a mapping from receive task element IDs to their linked send task element IDs.
 *
 * Send and receive tasks are linked by sharing the same messageRef.
 * This function finds all such pairs and returns a map:
 *   receiveTaskElementId → sendTaskElementId
 *
 * @param bpmnXml - The BPMN 2.0 XML source string
 * @returns Map from receive task element ID to linked send task element ID
 */
export async function buildReceiveToSendTaskMap(
  bpmnXml: string,
): Promise<Map<string, string>> {
  const flowElements = await getFlowElements(bpmnXml);

  // Group elements by messageRef ID
  const sendTasksByMessage = new Map<string, string>(); // messageId → sendTaskElementId
  const receiveTasksByMessage = new Map<string, string[]>(); // messageId → receiveTaskElementIds

  for (const el of flowElements) {
    if (el.$type === 'bpmn:SendTask') {
      const sendTask = el as SendTask;
      const msgRefId = sendTask.messageRef?.id;
      if (msgRefId) {
        sendTasksByMessage.set(msgRefId, sendTask.id);
      }
    } else if (el.$type === 'bpmn:ReceiveTask') {
      const receiveTask = el as ReceiveTask;
      const msgRefId = receiveTask.messageRef?.id;
      if (msgRefId) {
        const existing = receiveTasksByMessage.get(msgRefId) ?? [];
        existing.push(receiveTask.id);
        receiveTasksByMessage.set(msgRefId, existing);
      }
    }
  }

  // Build the receive → send map
  const result = new Map<string, string>();
  for (const [msgId, receiveTaskIds] of receiveTasksByMessage) {
    const sendTaskId = sendTasksByMessage.get(msgId);
    if (sendTaskId) {
      for (const receiveTaskId of receiveTaskIds) {
        result.set(receiveTaskId, sendTaskId);
      }
    }
  }

  return result;
}
