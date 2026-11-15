/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * BPMN XML Utility Functions
 *
 * Provides helper functions for manipulating BPMN XML elements via bpmn-js.
 * All functions use proper TypeScript types (minimal `any` usage).
 */

import BPMNModdle from 'bpmn-moddle';
import camundaDescriptor from 'camunda-bpmn-moddle/resources/camunda.json';
import type Modeler from 'bpmn-js/lib/Modeler';
import type { ModdleElement } from 'bpmn-js/lib/model/Types';
import xmlFormat from 'xml-formatter';
import type { TaskElementType } from '../components/MigrationKanbanBoard/types';

/** Format XML using xml-formatter; returns original string on error. */
export function safeFormatXml(xml: string): string {
  try {
    return xmlFormat(xml, {
      indentation: '  ',
      collapseContent: true,
      lineSeparator: '\n',
    });
  } catch {
    return xml;
  }
}

/**
 * Business object interface from bpmn-js
 */
interface BusinessObject {
  $type: string;
  id: string;
  name?: string;
  implementation?: string;
  messageRef?: { id: string; name?: string; $type: string };
  extensionElements?: ExtensionElements;
  [key: string]: any;
}

interface ExtensionElements {
  $type: string;
  values?: any[];
}

/**
 * Get the implementation attribute from an element
 */
export function getImplementation(element: ModdleElement): string {
  const businessObject = element.businessObject as BusinessObject;
  return businessObject.implementation || '';
}

/**
 * Set the implementation attribute on an element
 */
export function setImplementation(
  element: ModdleElement,
  modeler: Modeler,
  implementation: string,
): void {
  const modeling = modeler.get('modeling') as any;
  modeling.updateProperties(element, {
    implementation,
  });
}

/**
 * Get element type label for display
 */
export function getElementType(element: ModdleElement): string {
  const businessObject = element.businessObject as BusinessObject;
  const type = businessObject.$type;

  const typeLabels: Record<string, string> = {
    'bpmn:StartEvent': 'Start Event',
    'bpmn:EndEvent': 'End Event',
    'bpmn:ServiceTask': 'Service Task',
    'bpmn:UserTask': 'User Task',
    'bpmn:SendTask': 'Send Task',
    'bpmn:ReceiveTask': 'Receive Task',
    'bpmn:CallActivity': 'Call Activity',
    'bpmn:Task': 'Task',
    'bpmn:ExclusiveGateway': 'Exclusive Gateway',
    'bpmn:ParallelGateway': 'Parallel Gateway',
    'bpmn:InclusiveGateway': 'Inclusive Gateway',
    'bpmn:SequenceFlow': 'Sequence Flow',
  };

  return typeLabels[type] || type;
}

/**
 * Input/Output mapping interface
 */
export interface InputOutputMapping {
  name: string;
  type: 'input' | 'output';
  source: string;
  value: unknown;
  /** Target top-level data key for task output mappings */
  target?: string;
}

/**
 * Get input/output mappings from camunda:inputOutput extension
 */
export function getInputOutputMappings(
  element: ModdleElement,
): InputOutputMapping[] {
  const businessObject = element.businessObject as BusinessObject;
  const extensionElements = businessObject.extensionElements;

  if (!extensionElements || !extensionElements.values) {
    return [];
  }

  const mappings: InputOutputMapping[] = [];

  for (const ext of extensionElements.values) {
    // Check for both camunda:InputOutput and camunda:inputOutput (case variations)
    if (
      ext.$type === 'camunda:InputOutput' ||
      ext.$type === 'camunda:inputOutput'
    ) {
      // Get input parameters - check both inputParameters and $children
      const inputParams = ext.inputParameters || [];
      const outputParams = ext.outputParameters || [];

      // Also check $children for parsers that store nested elements there
      const children = ext.$children || [];
      for (const child of children) {
        if (
          child.$type === 'camunda:InputParameter' ||
          child.$type === 'camunda:inputParameter'
        ) {
          inputParams.push(child);
        } else if (
          child.$type === 'camunda:OutputParameter' ||
          child.$type === 'camunda:outputParameter'
        ) {
          outputParams.push(child);
        }
      }

      // Process input parameters
      for (const param of inputParams) {
        // Get value from various possible locations
        const value =
          param.value || param.definition?.value || param.$body || '';
        // Also check $children for script body
        const scriptChild = param.$children?.find(
          (c: any) =>
            c.$type === 'camunda:Script' || c.$type === 'camunda:script',
        );
        const scriptValue = scriptChild?.$body || scriptChild?.value || '';
        const finalValue = value || scriptValue;

        mappings.push({
          name: param.name,
          type: 'input',
          source: String(finalValue).startsWith('data.') ? 'mapped' : 'direct',
          value: finalValue,
        });
      }

      // Process output parameters
      for (const param of outputParams) {
        // Get value from various possible locations
        const value =
          param.value || param.definition?.value || param.$body || '';
        // Also check $children for script body
        const scriptChild = param.$children?.find(
          (c: any) =>
            c.$type === 'camunda:Script' || c.$type === 'camunda:script',
        );
        const scriptValue = scriptChild?.$body || scriptChild?.value || '';
        const finalValue = value || scriptValue;

        const mapping: InputOutputMapping = {
          name: param.name,
          type: 'output',
          source: String(finalValue).startsWith('data.') ? 'mapped' : 'direct',
          value: finalValue,
        };
        // Include target if this is a task output mapping to a data variable
        // Check both direct property and $attrs for custom attributes
        const target = param.target || param.$attrs?.target;
        if (target) {
          mapping.target = target;
        }
        mappings.push(mapping);
      }
    }
  }

  return mappings;
}

/**
 * Update input/output mappings on an element
 */
export function updateInputOutput(
  element: ModdleElement,
  modeler: Modeler,
  mappings: InputOutputMapping[],
): void {
  const modeling = modeler.get('modeling') as any;
  const moddle = modeler.get('moddle') as any;
  const businessObject = element.businessObject as BusinessObject;

  // Get or create extension elements
  const extensionElements: ExtensionElements =
    businessObject.extensionElements || moddle.create('bpmn:ExtensionElements');

  // Ensure values array exists
  if (!extensionElements.values) {
    extensionElements.values = [];
  }

  // Remove existing camunda:InputOutput
  extensionElements.values = extensionElements.values.filter(
    (ext: any) => ext.$type !== 'camunda:InputOutput',
  );

  // Create new camunda:InputOutput if we have mappings
  if (mappings.length > 0) {
    const inputOutput = moddle.create('camunda:InputOutput');

    const inputMappings = mappings.filter((m) => m.type === 'input');
    const outputMappings = mappings.filter((m) => m.type === 'output');

    // Create input parameters
    if (inputMappings.length > 0) {
      inputOutput.inputParameters = inputMappings.map((mapping) => {
        const param = moddle.create('camunda:InputParameter', {
          name: mapping.name,
        });

        if (mapping.source === 'mapped') {
          // Expression values (e.g., data.$input.xxx) use camunda:Script
          const script = moddle.create('camunda:Script', {
            value: String(mapping.value),
          });
          param.definition = script;
        } else {
          // Direct values use plain text ($body) — not evaluated as JavaScript
          param.value = String(mapping.value);
        }

        return param;
      });
    }

    // Create output parameters
    if (outputMappings.length > 0) {
      inputOutput.outputParameters = outputMappings.map((mapping) => {
        const param = moddle.create('camunda:OutputParameter', {
          name: mapping.name,
        });

        // Output mappings are always expressions (referencing task output fields)
        const script = moddle.create('camunda:Script', {
          value: String(mapping.value),
        });
        param.definition = script;

        return param;
      });
    }

    extensionElements.values.push(inputOutput);
  }

  // Update the element
  modeling.updateProperties(element, {
    extensionElements:
      extensionElements.values.length > 0 ? extensionElements : undefined,
  });
}

/**
 * CallActivity mapping interface
 */
export interface CallActivityInputMapping {
  source: string;
  target: string;
  isExpression: boolean;
}

export interface CallActivityOutputMapping {
  source: string;
  target: string;
}

/**
 * Get CallActivity input mappings (camunda:in)
 */
export function getCallActivityInputMappings(
  element: ModdleElement,
): CallActivityInputMapping[] {
  const businessObject = element.businessObject as BusinessObject;
  const extensionElements = businessObject.extensionElements;

  if (!extensionElements || !extensionElements.values) {
    return [];
  }

  const mappings: CallActivityInputMapping[] = [];

  for (const ext of extensionElements.values) {
    if (ext.$type === 'camunda:In') {
      mappings.push({
        source: ext.sourceExpression || ext.source || '',
        target: ext.target || '',
        isExpression: !!ext.sourceExpression,
      });
    }
  }

  return mappings;
}

/**
 * Update CallActivity input mappings (camunda:in)
 */
export function updateCallActivityInputMappings(
  element: ModdleElement,
  modeler: Modeler,
  mappings: CallActivityInputMapping[],
): void {
  const modeling = modeler.get('modeling') as any;
  const moddle = modeler.get('moddle') as any;
  const businessObject = element.businessObject as BusinessObject;

  // Get or create extension elements
  const extensionElements: ExtensionElements =
    businessObject.extensionElements || moddle.create('bpmn:ExtensionElements');

  // Ensure values array exists
  if (!extensionElements.values) {
    extensionElements.values = [];
  }

  // Remove existing camunda:In elements
  extensionElements.values = extensionElements.values.filter(
    (ext: any) => ext.$type !== 'camunda:In',
  );

  // Create new camunda:In elements
  for (const mapping of mappings) {
    const inElement = moddle.create('camunda:In', {
      target: mapping.target,
    });

    if (mapping.isExpression) {
      inElement.sourceExpression = mapping.source;
    } else {
      inElement.source = mapping.source;
    }

    extensionElements.values.push(inElement);
  }

  // Update the element
  modeling.updateProperties(element, {
    extensionElements:
      extensionElements.values.length > 0 ? extensionElements : undefined,
  });
}

/**
 * Get CallActivity output mappings (camunda:out)
 */
export function getCallActivityOutputMappings(
  element: ModdleElement,
): CallActivityOutputMapping[] {
  const businessObject = element.businessObject as BusinessObject;
  const extensionElements = businessObject.extensionElements;

  if (!extensionElements || !extensionElements.values) {
    return [];
  }

  const mappings: CallActivityOutputMapping[] = [];

  for (const ext of extensionElements.values) {
    if (ext.$type === 'camunda:Out') {
      mappings.push({
        source: ext.source || '',
        target: ext.target || '',
      });
    }
  }

  return mappings;
}

/**
 * Update CallActivity output mappings (camunda:out)
 */
export function updateCallActivityOutputMappings(
  element: ModdleElement,
  modeler: Modeler,
  mappings: CallActivityOutputMapping[],
): void {
  const modeling = modeler.get('modeling') as any;
  const moddle = modeler.get('moddle') as any;
  const businessObject = element.businessObject as BusinessObject;

  // Get or create extension elements
  const extensionElements: ExtensionElements =
    businessObject.extensionElements || moddle.create('bpmn:ExtensionElements');

  // Ensure values array exists
  if (!extensionElements.values) {
    extensionElements.values = [];
  }

  // Remove existing camunda:Out elements
  extensionElements.values = extensionElements.values.filter(
    (ext: any) => ext.$type !== 'camunda:Out',
  );

  // Create new camunda:Out elements
  for (const mapping of mappings) {
    const outElement = moddle.create('camunda:Out', {
      source: mapping.source,
      target: mapping.target,
    });

    extensionElements.values.push(outElement);
  }

  // Update the element
  modeling.updateProperties(element, {
    extensionElements:
      extensionElements.values.length > 0 ? extensionElements : undefined,
  });
}

/**
 * Called element interface for CallActivity
 */
export interface CalledElement {
  workflowName: string;
  versionId: string;
}

/**
 * Parse a calledElement string (format "workflowId:version") into its parts.
 * Splits on the LAST colon since workflowId can contain colons.
 */
export function parseCalledElement(calledElement: string): CalledElement {
  const lastColonIndex = calledElement.lastIndexOf(':');
  if (lastColonIndex > 0) {
    return {
      workflowName: calledElement.substring(0, lastColonIndex),
      versionId: calledElement.substring(lastColonIndex + 1),
    };
  }
  return { workflowName: calledElement, versionId: '' };
}

/**
 * Get called element from CallActivity
 */
export function getCalledElement(element: ModdleElement): CalledElement {
  const businessObject = element.businessObject as BusinessObject;
  return parseCalledElement(businessObject.calledElement || '');
}

/**
 * Set called element on CallActivity
 */
export function setCalledElement(
  element: ModdleElement,
  modeler: Modeler,
  workflowName: string,
  versionId: string,
): void {
  const modeling = modeler.get('modeling') as any;

  // Store as workflowName:versionId
  const calledElement = versionId
    ? `${workflowName}:${versionId}`
    : workflowName;

  modeling.updateProperties(element, {
    calledElement,
  });
}

/**
 * Output mapping to top-level data key.
 * Maps a task output field to a top-level key in workflow data.
 * This enables loop patterns where a task's output can overwrite a variable
 * that is subsequently used as input to an earlier task.
 */
export interface TaskOutputMapping {
  /** Output field name from task output */
  name: string;
  /** Target top-level key in data */
  target: string;
}

/**
 * Get output mappings from an element.
 * Output mappings are camunda:outputParameter elements with a target attribute.
 * We only read from outputParameters array (not $children) to avoid duplicates.
 */
export function getTaskOutputMappings(
  element: ModdleElement,
): TaskOutputMapping[] {
  const businessObject = element.businessObject as BusinessObject;
  const extensionElements = businessObject.extensionElements;

  if (!extensionElements || !extensionElements.values) {
    return [];
  }

  const mappings: TaskOutputMapping[] = [];
  const seenTargets = new Set<string>(); // Track seen targets to avoid duplicates

  for (const ext of extensionElements.values) {
    // Check for both case variations of camunda:InputOutput
    if (
      ext.$type === 'camunda:InputOutput' ||
      ext.$type === 'camunda:inputOutput'
    ) {
      // Only read from outputParameters array to avoid duplicates with $children
      const outputParams = ext.outputParameters || [];

      for (const param of outputParams) {
        // Check both direct property and $attrs for target attribute
        const target = param.target || param.$attrs?.target;
        if (!target) continue;

        // Extract the output field name from the script expression
        // (data.<elementId>.output.<fieldName>), falling back to param.name.
        let outputFieldName = param.name;
        const scriptChild =
          param.definition ||
          param.$children?.find(
            (c: any) =>
              c.$type === 'camunda:Script' || c.$type === 'camunda:script',
          );
        const scriptValue = scriptChild?.value || scriptChild?.$body;
        if (scriptValue) {
          const match = /\.output\.(\w+)$/.exec(String(scriptValue));
          if (match) {
            outputFieldName = match[1];
          }
        }

        const dedupeKey = `${outputFieldName}:${target}`;
        if (!seenTargets.has(dedupeKey)) {
          seenTargets.add(dedupeKey);
          mappings.push({
            name: outputFieldName,
            target: target,
          });
        }
      }
    }
  }

  return mappings;
}

/**
 * Update output mappings on an element.
 * Creates camunda:outputParameter elements with target attribute.
 * Preserves existing input parameters and output parameters without target.
 */
export function updateTaskOutputMappings(
  element: ModdleElement,
  modeler: Modeler,
  mappings: TaskOutputMapping[],
): void {
  const modeling = modeler.get('modeling') as any;
  const moddle = modeler.get('moddle') as any;
  const businessObject = element.businessObject as BusinessObject;

  // Get or create extension elements
  const extensionElements: ExtensionElements =
    businessObject.extensionElements || moddle.create('bpmn:ExtensionElements');

  // Ensure values array exists
  if (!extensionElements.values) {
    extensionElements.values = [];
  }

  // Find or create InputOutput element
  let inputOutput = extensionElements.values.find(
    (ext: any) => ext.$type === 'camunda:InputOutput',
  );

  if (!inputOutput) {
    inputOutput = moddle.create('camunda:InputOutput');
    extensionElements.values.push(inputOutput);
  }

  // Preserve existing output parameters that don't have a target (workflow output mappings)
  // Check both direct property and $attrs for target attribute
  const existingOutputParams = inputOutput.outputParameters || [];
  const nonTargetOutputParams = existingOutputParams.filter(
    (param: any) => !param.target && !param.$attrs?.target,
  );

  // Each output parameter uses a camunda:script expression to extract the
  // specific field: data.<elementId>.output.<fieldName> → data.<target>
  const elementId = (element.businessObject as BusinessObject).id;
  const targetOutputParams = mappings.map((mapping) => {
    const param = moddle.create('camunda:OutputParameter', {
      name: mapping.target,
      target: mapping.target,
    });
    const script = moddle.create('camunda:Script', {
      value: `data.${elementId}.output.${mapping.name}`,
    });
    param.definition = script;
    return param;
  });

  // Combine non-target and target output parameters
  inputOutput.outputParameters = [
    ...nonTargetOutputParams,
    ...targetOutputParams,
  ];

  // Update the element
  modeling.updateProperties(element, {
    extensionElements:
      extensionElements.values.length > 0 ? extensionElements : undefined,
  });
}

/**
 * Ensure a BPMN message definition exists at the root definitions level.
 * Creates the message if it doesn't already exist. This is needed so
 * send/receive tasks can reference a shared message.
 */
export function ensureMessageDefinition(
  modeler: Modeler,
  messageId: string,
): void {
  const moddle = modeler.get('moddle') as any;
  const canvas = modeler.get('canvas') as any;

  // Get root element (definitions)
  const rootElement = canvas.getRootElement();
  const definitions = rootElement.businessObject.$parent;

  // Check if message already exists
  const existingMessage = definitions.rootElements?.find(
    (el: any) => el.$type === 'bpmn:Message' && el.id === messageId,
  );

  if (!existingMessage) {
    const message = moddle.create('bpmn:Message', {
      id: messageId,
      name: messageId,
    });

    // Add to root elements
    if (!definitions.rootElements) {
      definitions.rootElements = [];
    }
    definitions.rootElements.push(message);
  }
}

/**
 * Set the messageRef property on a send or receive task element,
 * linking it to a message definition.
 */
export function setMessageRef(
  element: ModdleElement,
  modeler: Modeler,
  messageId: string,
): void {
  const modeling = modeler.get('modeling') as any;
  const canvas = modeler.get('canvas') as any;

  // Get the message definition reference from root definitions
  const rootElement = canvas.getRootElement();
  const definitions = rootElement.businessObject.$parent;

  const message = definitions.rootElements?.find(
    (el: any) => el.$type === 'bpmn:Message' && el.id === messageId,
  );

  if (!message) {
    throw new Error(`Message ${messageId} not found in definitions`);
  }

  // Set messageRef on the element's business object and update via modeling API
  (element.businessObject as BusinessObject).messageRef = message;
  modeling.updateProperties(element, { messageRef: message });
}

/**
 * Get the messageRef ID from a send or receive task element.
 * Returns the message ID string or null if no message is referenced.
 */
export function getMessageRef(element: ModdleElement): string | null {
  const businessObject = element.businessObject as BusinessObject;
  return businessObject?.messageRef?.id || null;
}

/**
 * Convenience function that creates a message definition and links both
 * a send task and receive task to it. Uses the send task's implementation
 * name to generate the message ID.
 */
export function linkSendReceiveTasks(
  sendElement: ModdleElement,
  receiveElement: ModdleElement,
  modeler: Modeler,
): void {
  const sendBusinessObject = sendElement.businessObject as BusinessObject;
  const implementationName =
    sendBusinessObject.implementation || sendBusinessObject.id;

  // Derive message ID from the send task's implementation + element ID
  const messageId = `Message_${implementationName}_${sendBusinessObject.id}`;

  // Ensure the message definition exists at the root level
  ensureMessageDefinition(modeler, messageId);

  // Link both tasks to the shared message
  setMessageRef(sendElement, modeler, messageId);
  setMessageRef(receiveElement, modeler, messageId);
}

// ─── BPMN Moddle-based XML Extraction ───────────────────────────────────────

/** BPMN element types that we extract as task elements */
const TASK_ELEMENT_TYPES: Set<string> = new Set<string>([
  'bpmn:ServiceTask',
  'bpmn:UserTask',
  'bpmn:SendTask',
  'bpmn:ReceiveTask',
]);

/** A task element extracted from BPMN XML via bpmn-moddle */
export interface XmlTaskElement {
  id: string;
  name: string;
  type: TaskElementType;
  parentWorkflowName?: string;
  engineName?: string;
  /**
   * Optional `mat:labelKey` — an i18n key, namespace-qualified
   * (`<namespace>:<key.path>`), that the owning engine's pilet registers a
   * translation for.
   *
   * The `name` attribute is authored in English and is all the board had to show
   * before this, so a Japanese user reading a localised task page still saw an
   * English card. An engine cannot be given a slot in the shell's translation
   * files, but its pilet already registers its own namespace into the shared
   * i18n instance — so the engine names a key here and the shell resolves it
   * without knowing anything about the engine's vocabulary. `name` stays the
   * fallback for BPMN authored without one.
   */
  labelKey?: string;
  /**
   * Optional `mat:entityFilter` — which of the wave's entities the task is
   * for, as `<metadataField>=<value>` or `<metadataField>!=<value>` against
   * `migration.entities[].metadata` (e.g.
   * `recMigrationStrategy=oracle-data-pump-and-aws-dms` for Path B). A wave
   * runs every database through one instance, so a task for none of them has
   * nothing to do; the board hides it until it runs.
   */
  entityFilter?: string;
  /** Optional `mat:entityFilterLabel` — the badge's name for that scope, e.g.
   * "DataPump + DMS". */
  entityFilterLabel?: string;
}

function engineNameFromImplementation(
  implementation: unknown,
): string | undefined {
  if (typeof implementation !== 'string') return undefined;
  const colon = implementation.indexOf(':');
  return colon > 0 ? implementation.slice(0, colon) : undefined;
}

/**
 * Callback to resolve a sub-workflow's XML from its calledElement reference.
 * The calledElement is in "workflowId:version" format.
 * Return null if the sub-workflow cannot be resolved.
 */
export type SubWorkflowResolver = (
  calledElement: string,
) => Promise<string | null>;

/**
 * Parse BPMN XML and extract all task elements using bpmn-moddle.
 *
 * Uses the typed bpmn-moddle `fromXML` API to parse the XML into a
 * `Definitions` model tree, then walks `Process.flowElements` to find
 * task elements (ServiceTask, UserTask, SendTask, ReceiveTask).
 *
 * When a CallActivity with a calledElement is found and a resolver is provided,
 * recursively extracts tasks from the referenced sub-workflow.
 */
export async function extractTaskElements(
  xml: string,
  resolver?: SubWorkflowResolver,
  visited?: Set<string>,
): Promise<XmlTaskElement[]> {
  if (!xml) {
    console.warn('[extractTaskElements] No XML provided');
    return [];
  }

  const seen = visited || new Set<string>();

  try {
    const moddle = new BPMNModdle({ camunda: camundaDescriptor });
    const { rootElement } = await moddle.fromXML(xml);

    const definitions = rootElement as BPMNModdle.Definitions;
    const elements: XmlTaskElement[] = [];
    const subWorkflowPromises: Promise<XmlTaskElement[]>[] = [];

    for (const rootEl of definitions.rootElements ?? []) {
      if (rootEl.$type === 'bpmn:Process') {
        const process = rootEl as BPMNModdle.Process;
        for (const flowEl of process.flowElements ?? []) {
          if (TASK_ELEMENT_TYPES.has(flowEl.$type)) {
            // `mat:labelKey` is not in any moddle descriptor, so bpmn-moddle
            // parks it in `$attrs` under its literal prefixed name rather than
            // promoting it to a property. Reading it from there keeps the
            // attribute working without registering a MAT moddle extension in
            // every parser and editor that touches this XML.
            const attrs = (
              flowEl as unknown as { $attrs?: Record<string, string> }
            ).$attrs;
            // `mat:boardHidden="true"`: bookkeeping the workflow does for its
            // gateways (e.g. counting a wave's databases), not a step anyone
            // follows on the board.
            if (attrs?.['mat:boardHidden'] === 'true') continue;
            const labelKey = attrs?.['mat:labelKey'];
            const entityFilter = attrs?.['mat:entityFilter'];
            const entityFilterLabel = attrs?.['mat:entityFilterLabel'];
            elements.push({
              id: flowEl.id,
              name: flowEl.name || flowEl.id,
              type: flowEl.$type as TaskElementType,
              engineName: engineNameFromImplementation(
                (flowEl as any).implementation,
              ),
              ...(labelKey ? { labelKey } : {}),
              ...(entityFilter ? { entityFilter } : {}),
              ...(entityFilterLabel ? { entityFilterLabel } : {}),
            });
          } else if (
            flowEl.$type === 'bpmn:CallActivity' &&
            resolver &&
            (flowEl as any).calledElement
          ) {
            const calledElement = (flowEl as any).calledElement as string;
            const callActivityId = flowEl.id;
            const callActivityName = flowEl.name || callActivityId;
            // Each sibling CallActivity gets its own sub-task extraction.
            // Pass a copy of `seen` so siblings don't block each other,
            // but cycles within a single recursive chain are still prevented.
            const childSeen = new Set(seen);
            childSeen.add(calledElement);
            subWorkflowPromises.push(
              resolver(calledElement).then(async (subXml) => {
                if (!subXml) return [];
                const subTasks = await extractTaskElements(
                  subXml,
                  resolver,
                  childSeen,
                );
                return subTasks.map((t) => ({
                  ...t,
                  id: `${callActivityId}/${t.id}`,
                  parentWorkflowName: t.parentWorkflowName || callActivityName,
                }));
              }),
            );
          }
        }
      }
    }

    const subResults = await Promise.all(subWorkflowPromises);
    for (const subElements of subResults) {
      elements.push(...subElements);
    }

    console.log(
      '[extractTaskElements] Extracted',
      elements.length,
      'task elements:',
      elements.map((e) => `${e.id} (${e.type})`),
    );
    return elements;
  } catch (err) {
    console.error('[extractTaskElements] Failed to parse BPMN XML:', err);
    return [];
  }
}

// ─── Workflow Graph Expansion (for dependency analysis) ─────────────────────

export interface ExpandedWorkflowGraph {
  taskIds: Set<string>;
  startEventIds: Set<string>;
  endEventIds: Set<string>;
  outgoing: Map<string, string[]>;
  divergingGatewayIds: Set<string>;
  parallelJoinIds: Set<string>;
  callActivities: Array<{ id: string; calledElement: string }>;
}

// Incoming-edge count per node, derived from an outgoing-edge map.
export function computeInDegree(
  outgoing: Map<string, string[]>,
): Map<string, number> {
  const inDegree = new Map<string, number>();
  for (const targets of outgoing.values()) {
    for (const tgt of targets) {
      inDegree.set(tgt, (inDegree.get(tgt) ?? 0) + 1);
    }
  }
  return inDegree;
}

/**
 * Parse a BPMN XML document into a graph structure using bpmn-moddle.
 * Also collects CallActivity elements in the same pass.
 */
export async function parseWorkflowGraph(
  xml: string,
): Promise<ExpandedWorkflowGraph> {
  const moddle = new BPMNModdle({ camunda: camundaDescriptor });
  const { rootElement } = await moddle.fromXML(xml);
  const definitions = rootElement as BPMNModdle.Definitions;

  const taskIds = new Set<string>();
  const startEventIds = new Set<string>();
  const endEventIds = new Set<string>();
  const outgoing = new Map<string, string[]>();
  const divergingGatewayIds = new Set<string>();
  const parallelJoinIds = new Set<string>();
  const callActivities: Array<{ id: string; calledElement: string }> = [];

  for (const rootEl of definitions.rootElements ?? []) {
    if (rootEl.$type !== 'bpmn:Process') continue;
    const process = rootEl as BPMNModdle.Process;

    for (const flowEl of process.flowElements ?? []) {
      if (TASK_ELEMENT_TYPES.has(flowEl.$type)) {
        taskIds.add(flowEl.id);
      } else if (flowEl.$type === 'bpmn:StartEvent') {
        startEventIds.add(flowEl.id);
      } else if (flowEl.$type === 'bpmn:EndEvent') {
        endEventIds.add(flowEl.id);
      } else if (flowEl.$type === 'bpmn:SequenceFlow') {
        const src = (flowEl as any).sourceRef?.id;
        const tgt = (flowEl as any).targetRef?.id;
        if (src && tgt) {
          const list = outgoing.get(src) || [];
          list.push(tgt);
          outgoing.set(src, list);
        }
      } else if (
        flowEl.$type === 'bpmn:CallActivity' &&
        (flowEl as any).calledElement
      ) {
        callActivities.push({
          id: flowEl.id,
          calledElement: (flowEl as any).calledElement,
        });
      }
    }

    const inDegree = computeInDegree(outgoing);

    for (const flowEl of process.flowElements ?? []) {
      // Diverging gateways: more than one outgoing flow (a decision point)
      if (
        flowEl.$type === 'bpmn:ExclusiveGateway' ||
        flowEl.$type === 'bpmn:InclusiveGateway'
      ) {
        const outFlows = outgoing.get(flowEl.id);
        if (outFlows && outFlows.length > 1) {
          divergingGatewayIds.add(flowEl.id);
        }
      }
      // Parallel joins: more than one incoming flow (a synchronization point)
      if (
        flowEl.$type === 'bpmn:ParallelGateway' &&
        (inDegree.get(flowEl.id) ?? 0) > 1
      ) {
        parallelJoinIds.add(flowEl.id);
      }
    }
  }

  return {
    taskIds,
    startEventIds,
    endEventIds,
    outgoing,
    divergingGatewayIds,
    parallelJoinIds,
    callActivities,
  };
}

/**
 * Expand CallActivities inline: replace each CallActivity node with
 * edges connecting its predecessors to the sub-workflow's start tasks
 * and the sub-workflow's end tasks to its successors.
 *
 * Uses a visited set per recursive chain to prevent infinite recursion
 * from cyclic references, while allowing sibling CallActivities to
 * reference the same workflow.
 */
export async function expandCallActivities(
  xml: string,
  resolver?: SubWorkflowResolver,
  visited?: Set<string>,
): Promise<ExpandedWorkflowGraph> {
  const graph = await parseWorkflowGraph(xml);
  const { callActivities: callActivitiesFound } = graph;

  if (!resolver || callActivitiesFound.length === 0) {
    for (const ca of callActivitiesFound) {
      graph.taskIds.delete(ca.id);
    }
    return graph;
  }

  const seen = visited || new Set<string>();

  const subXmls = await Promise.all(
    callActivitiesFound.map((ca) => resolver(ca.calledElement)),
  );

  for (let i = 0; i < callActivitiesFound.length; i++) {
    const ca = callActivitiesFound[i];
    const subXml = subXmls[i];

    graph.taskIds.delete(ca.id);

    if (!subXml || seen.has(ca.calledElement)) continue;

    const childSeen = new Set(seen);
    childSeen.add(ca.calledElement);

    const subGraph = await expandCallActivities(subXml, resolver, childSeen);
    const prefix = `${ca.id}/`;

    const prefixedTaskIds = new Set(
      [...subGraph.taskIds].map((id) => prefix + id),
    );
    const prefixedStartEvents = new Set(
      [...subGraph.startEventIds].map((id) => prefix + id),
    );
    const prefixedEndEvents = new Set(
      [...subGraph.endEventIds].map((id) => prefix + id),
    );

    for (const id of prefixedTaskIds) graph.taskIds.add(id);
    for (const id of subGraph.divergingGatewayIds)
      graph.divergingGatewayIds.add(prefix + id);
    for (const id of subGraph.parallelJoinIds)
      graph.parallelJoinIds.add(prefix + id);
    for (const [src, targets] of subGraph.outgoing) {
      const prefixedSrc = prefix + src;
      const prefixedTargets = targets.map((t) => prefix + t);
      const existing = graph.outgoing.get(prefixedSrc) || [];
      existing.push(...prefixedTargets);
      graph.outgoing.set(prefixedSrc, existing);
    }

    for (const [, targets] of graph.outgoing) {
      const idx = targets.indexOf(ca.id);
      if (idx !== -1) {
        targets.splice(idx, 1);
        targets.push(...prefixedStartEvents);
      }
    }

    const caTargets = graph.outgoing.get(ca.id) || [];
    graph.outgoing.delete(ca.id);
    for (const endId of prefixedEndEvents) {
      const existing = graph.outgoing.get(endId) || [];
      existing.push(...caTargets);
      graph.outgoing.set(endId, existing);
    }
  }

  return graph;
}
