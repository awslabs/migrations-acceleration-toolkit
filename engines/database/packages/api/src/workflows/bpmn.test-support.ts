/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { readFile } from 'fs/promises';
import { join } from 'path';
import BpmnModdle from 'bpmn-moddle';

interface IBpmnElement {
  readonly $type: string;
  readonly id: string;
}

/** A process's flow element, with the attributes the tests read. */
export interface IBpmnFlowElement extends IBpmnElement {
  readonly name?: string;
  readonly implementation?: string;
  readonly messageRef?: { id: string };
  readonly default?: { id: string };
  readonly incoming?: IBpmnSequenceFlow[];
  readonly outgoing?: IBpmnSequenceFlow[];
  readonly sourceRef?: { id: string };
  readonly targetRef?: { id: string };
  /** Boundary events only: the activity the event is attached to. */
  readonly attachedToRef?: { id: string };
  readonly eventDefinitions?: { $type: string; errorRef?: unknown }[];
}

export interface IBpmnSequenceFlow extends IBpmnFlowElement {
  readonly sourceRef: { id: string };
  readonly targetRef: { id: string };
}

function isSequenceFlow(el: IBpmnFlowElement): el is IBpmnSequenceFlow {
  return el.$type === 'bpmn:SequenceFlow';
}

export interface IBpmnProcess {
  readonly xml: string;
  readonly rootElements: IBpmnElement[];
  readonly flowElements: IBpmnFlowElement[];
  readonly elements: Map<string, IBpmnFlowElement>;
  readonly flows: IBpmnSequenceFlow[];
  /** The elements the diagram draws. */
  readonly diagramElementIds: Set<string>;
}

/** A workflow next to this file, with its process's elements by id and its sequence flows. */
export async function loadProcess(fileName: string): Promise<IBpmnProcess> {
  const xml = await readFile(join(__dirname, fileName), 'utf-8');
  const { rootElement } = await new BpmnModdle().fromXML(xml);
  const definitions = rootElement as unknown as {
    rootElements: Array<IBpmnElement & { flowElements?: IBpmnFlowElement[] }>;
    diagrams?: Array<{
      plane?: { planeElement?: Array<{ bpmnElement?: { id: string } }> };
    }>;
  };
  const process = definitions.rootElements.find(
    (el) => el.$type === 'bpmn:Process',
  );
  if (!process) throw new Error(`No bpmn:Process in ${fileName}`);
  const flowElements = process.flowElements ?? [];
  return {
    xml,
    rootElements: definitions.rootElements,
    flowElements,
    elements: new Map(flowElements.map((el) => [el.id, el])),
    flows: flowElements.filter(isSequenceFlow),
    diagramElementIds: new Set(
      (definitions.diagrams ?? []).flatMap((diagram) =>
        (diagram.plane?.planeElement ?? []).flatMap((shape) =>
          shape.bpmnElement ? [shape.bpmnElement.id] : [],
        ),
      ),
    ),
  };
}

/**
 * The ids reachable from `startId` along the sequence flows `follows` lets
 * through. A boundary event has no incoming flow: it is reached from the
 * activity it is attached to, by an error raised on it.
 */
export function reachableFrom(
  flowElements: readonly IBpmnFlowElement[],
  startId: string,
  follows: (flow: IBpmnSequenceFlow) => boolean = () => true,
): Set<string> {
  const edges = new Map<string, string[]>();
  const addEdge = (from: string, to: string) =>
    edges.set(from, [...(edges.get(from) ?? []), to]);
  for (const el of flowElements) {
    if (isSequenceFlow(el) && follows(el)) {
      addEdge(el.sourceRef.id, el.targetRef.id);
    }
    if (el.$type === 'bpmn:BoundaryEvent' && el.attachedToRef) {
      addEdge(el.attachedToRef.id, el.id);
    }
  }
  const visited = new Set<string>();
  const stack = [startId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    stack.push(...(edges.get(current) ?? []));
  }
  return visited;
}
