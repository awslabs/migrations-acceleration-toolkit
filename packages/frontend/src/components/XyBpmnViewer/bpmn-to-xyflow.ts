/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * BPMN XML to xyflow converter.
 *
 * Uses bpmn-moddle (with camunda extension) to parse BPMN XML, then converts
 * the process elements + DI coordinates into xyflow nodes/edges with metadata.
 */

import BpmnModdle from 'bpmn-moddle';
import camundaDescriptor from 'camunda-bpmn-moddle/resources/camunda.json';
import type {
  BpmnNode,
  BpmnEdge,
  BpmnNodeData,
  BpmnEdgeData,
  BpmnElementMetadata,
  BpmnParseResult,
  InputOutputMapping,
  CallActivityInputMapping,
  CallActivityOutputMapping,
} from './types.js';
import { Z_INDEX } from './nodes/shared.js';

const moddle = new BpmnModdle({ camunda: camundaDescriptor });

// Map BPMN element types to xyflow node types
function toNodeType(bpmnType: string): string {
  switch (bpmnType) {
    case 'bpmn:StartEvent':
      return 'startEvent';
    case 'bpmn:EndEvent':
      return 'endEvent';
    case 'bpmn:ExclusiveGateway':
    case 'bpmn:ParallelGateway':
    case 'bpmn:InclusiveGateway':
      return 'gateway';
    case 'bpmn:CallActivity':
      return 'callActivity';
    case 'bpmn:BoundaryEvent':
      return 'boundaryEvent';
    case 'bpmn:UserTask':
    case 'bpmn:ServiceTask':
    case 'bpmn:SendTask':
    case 'bpmn:ReceiveTask':
    case 'bpmn:Task':
      return 'bpmnTask';
    default:
      return 'bpmnTask';
  }
}

/**
 * Case-insensitive match for camunda extension $type values.
 * bpmn-moddle can produce either PascalCase or camelCase for camunda types.
 */
function isCamundaType(element: { $type?: string }, typeName: string): boolean {
  return element.$type?.toLowerCase() === `camunda:${typeName}`.toLowerCase();
}

function extractInputOutputMappings(businessObject: any): {
  inputs: InputOutputMapping[];
  outputs: InputOutputMapping[];
} {
  const inputs: InputOutputMapping[] = [];
  const outputs: InputOutputMapping[] = [];
  const extensionElements = businessObject.extensionElements;
  if (!extensionElements?.values) return { inputs, outputs };

  for (const ext of extensionElements.values) {
    if (!isCamundaType(ext, 'InputOutput')) continue;

    const inputParams = ext.inputParameters || [];
    const outputParams = ext.outputParameters || [];

    const children = ext.$children || [];
    for (const child of children) {
      if (isCamundaType(child, 'InputParameter')) {
        inputParams.push(child);
      } else if (isCamundaType(child, 'OutputParameter')) {
        outputParams.push(child);
      }
    }

    for (const param of inputParams) {
      const value = param.value || param.definition?.value || param.$body || '';
      const scriptChild = param.$children?.find((c: any) =>
        isCamundaType(c, 'Script'),
      );
      const scriptValue = scriptChild?.$body || scriptChild?.value || '';
      const finalValue = value || scriptValue;
      inputs.push({
        name: param.name,
        type: 'input',
        source: String(finalValue).startsWith('data.') ? 'mapped' : 'direct',
        value: finalValue,
      });
    }

    for (const param of outputParams) {
      const value = param.value || param.definition?.value || param.$body || '';
      const scriptChild = param.$children?.find((c: any) =>
        isCamundaType(c, 'Script'),
      );
      const scriptValue = scriptChild?.$body || scriptChild?.value || '';
      const finalValue = value || scriptValue;
      const mapping: InputOutputMapping = {
        name: param.name,
        type: 'output',
        source: String(finalValue).startsWith('data.') ? 'mapped' : 'direct',
        value: finalValue,
      };
      const target = param.target || param.$attrs?.target;
      if (target) mapping.target = target;
      outputs.push(mapping);
    }
  }

  return { inputs, outputs };
}

function extractCallActivityInputMappings(
  businessObject: any,
): CallActivityInputMapping[] {
  const mappings: CallActivityInputMapping[] = [];
  const extensionElements = businessObject.extensionElements;
  if (!extensionElements?.values) return mappings;

  for (const ext of extensionElements.values) {
    if (isCamundaType(ext, 'In')) {
      mappings.push({
        source: ext.sourceExpression || ext.source || '',
        target: ext.target || '',
        isExpression: !!ext.sourceExpression,
      });
    }
  }
  return mappings;
}

function extractCallActivityOutputMappings(
  businessObject: any,
): CallActivityOutputMapping[] {
  const mappings: CallActivityOutputMapping[] = [];
  const extensionElements = businessObject.extensionElements;
  if (!extensionElements?.values) return mappings;

  for (const ext of extensionElements.values) {
    if (isCamundaType(ext, 'Out')) {
      mappings.push({
        source: ext.source || '',
        target: ext.target || '',
      });
    }
  }
  return mappings;
}

function extractMetadata(businessObject: any): BpmnElementMetadata {
  const meta: BpmnElementMetadata = {
    id: businessObject.id,
    name: businessObject.name,
    bpmnType: businessObject.$type,
    inputMappings: [],
    outputMappings: [],
  };

  if (businessObject.documentation?.length > 0) {
    meta.documentation = businessObject.documentation[0].text;
  }

  if (businessObject.implementation) {
    meta.implementation = businessObject.implementation;
  }

  if (businessObject.messageRef) {
    meta.messageRef = businessObject.messageRef.id;
  }

  if (businessObject.conditionExpression) {
    meta.conditionExpression = businessObject.conditionExpression.body || '';
  }

  if (businessObject.calledElement) {
    const calledElement = businessObject.calledElement;
    const lastColonIndex = calledElement.lastIndexOf(':');
    if (lastColonIndex > 0) {
      meta.calledElement = {
        workflowName: calledElement.substring(0, lastColonIndex),
        versionId: calledElement.substring(lastColonIndex + 1),
      };
    } else {
      meta.calledElement = { workflowName: calledElement, versionId: '' };
    }
  }

  if (businessObject.attachedToRef) {
    meta.attachedToRef = businessObject.attachedToRef.id;
  }

  const { inputs, outputs } = extractInputOutputMappings(businessObject);
  meta.inputMappings = inputs;
  meta.outputMappings = outputs;

  if (businessObject.$type === 'bpmn:CallActivity') {
    meta.callActivityInputMappings =
      extractCallActivityInputMappings(businessObject);
    meta.callActivityOutputMappings =
      extractCallActivityOutputMappings(businessObject);
  }

  return meta;
}

/**
 * Parse BPMN XML and convert to xyflow nodes, edges, and a metadata map.
 */
export async function parseBpmnXml(xml: string): Promise<BpmnParseResult> {
  const { rootElement } = await moddle.fromXML(xml);

  // Cast to any since bpmn-moddle types don't expose these runtime properties
  const root = rootElement as any;

  // Find the process element
  const process = root.rootElements?.find(
    (el: any) => el.$type === 'bpmn:Process',
  );
  if (!process) {
    throw new Error('No bpmn:Process found in BPMN XML');
  }

  // Find the DI diagram
  const diagram = root.diagrams?.[0];
  const plane = diagram?.plane;
  if (!plane) {
    throw new Error('No BPMN DI diagram found');
  }

  // Build a map from element ID -> DI shape/edge
  const diShapes = new Map<string, any>();
  const diEdges = new Map<string, any>();
  for (const planeElement of plane.planeElement || []) {
    const bpmnElementId = planeElement.bpmnElement?.id;
    if (!bpmnElementId) continue;
    if (planeElement.$type === 'bpmndi:BPMNShape') {
      diShapes.set(bpmnElementId, planeElement);
    } else if (planeElement.$type === 'bpmndi:BPMNEdge') {
      diEdges.set(bpmnElementId, planeElement);
    }
  }

  // Build a flat list of all flow elements including boundary events
  const flowElements: any[] = [...(process.flowElements || [])];

  // Boundary events may also be in flowElements but let's ensure we find them
  // They can also reference via attachedToRef

  const nodes: BpmnNode[] = [];
  const edges: BpmnEdge[] = [];
  const metadataMap = new Map<string, BpmnElementMetadata>();

  for (const element of flowElements) {
    const metadata = extractMetadata(element);
    metadataMap.set(element.id, metadata);

    if (element.$type === 'bpmn:SequenceFlow') {
      // Edge
      const diEdge = diEdges.get(element.id);
      const waypoints: Array<{ x: number; y: number }> = [];
      if (diEdge?.waypoint) {
        for (const wp of diEdge.waypoint) {
          waypoints.push({ x: wp.x, y: wp.y });
        }
      }

      // Extract label position from DI
      let labelPosition: { x: number; y: number } | undefined;
      if (diEdge?.label?.bounds) {
        const lb = diEdge.label.bounds;
        labelPosition = {
          x: lb.x + lb.width / 2,
          y: lb.y + lb.height / 2,
        };
      }

      const edgeData: BpmnEdgeData = {
        label: element.name || undefined,
        labelPosition,
        metadata,
        executionStatus: null,
        hasExecution: false,
        waypoints,
      };

      edges.push({
        id: element.id,
        type: 'sequenceFlow',
        source: element.sourceRef?.id || '',
        target: element.targetRef?.id || '',
        zIndex: Z_INDEX.edge,
        data: edgeData,
      });
    } else {
      // Node
      const diShape = diShapes.get(element.id);
      if (!diShape?.bounds) continue;

      const { x, y, width, height } = diShape.bounds;

      const nodeData: BpmnNodeData = {
        label: element.name || '',
        bpmnType: element.$type,
        metadata,
        executionStatus: null,
        hasExecution: false,
        isSelected: false,
      };

      nodes.push({
        id: element.id,
        type: toNodeType(element.$type),
        position: { x, y },
        width,
        height,
        ...(element.$type === 'bpmn:BoundaryEvent'
          ? { zIndex: Z_INDEX.boundaryEvent }
          : {}),
        data: nodeData,
      });
    }
  }

  return { nodes, edges, metadataMap };
}
