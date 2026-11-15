/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * BPMN Validation Utilities
 *
 * Validates BPMN XML structure and configuration
 */

import type { ModdleElement } from 'bpmn-js/lib/model/Types';

export interface ValidationError {
  elementId: string;
  elementName?: string;
  message: string;
  severity: 'error' | 'warning';
}

/**
 * Validate BPMN XML structure
 */
export function validateBpmnXml(xml: string): ValidationError[] {
  const errors: ValidationError[] = [];

  // Basic XML validation
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xml, 'text/xml');
    const parserError = doc.querySelector('parsererror');

    if (parserError) {
      errors.push({
        elementId: 'root',
        message: 'Invalid XML structure',
        severity: 'error',
      });
    }
  } catch (error) {
    errors.push({
      elementId: 'root',
      message: `XML parsing error: ${(error as Error).message}`,
      severity: 'error',
    });
  }

  return errors;
}

/**
 * Validate workflow configuration
 */
export function validateWorkflow(elements: ModdleElement[]): ValidationError[] {
  const errors: ValidationError[] = [];

  // Check for start event
  const startEvents = elements.filter(
    (el) => el.businessObject.$type === 'bpmn:StartEvent',
  );
  if (startEvents.length === 0) {
    errors.push({
      elementId: 'workflow',
      message: 'Workflow must have at least one start event',
      severity: 'error',
    });
  }

  // Check for end event
  const endEvents = elements.filter(
    (el) => el.businessObject.$type === 'bpmn:EndEvent',
  );
  if (endEvents.length === 0) {
    errors.push({
      elementId: 'workflow',
      message: 'Workflow must have at least one end event',
      severity: 'warning',
    });
  }

  // Validate each element
  elements.forEach((element) => {
    const bo = element.businessObject;

    // Check service tasks have implementation
    if (
      bo.$type === 'bpmn:ServiceTask' ||
      bo.$type === 'bpmn:UserTask' ||
      bo.$type === 'bpmn:SendTask' ||
      bo.$type === 'bpmn:ReceiveTask'
    ) {
      if (!bo.implementation) {
        errors.push({
          elementId: bo.id,
          elementName: bo.name,
          message: 'Task must have an implementation selected',
          severity: 'error',
        });
      }
    }

    // Check CallActivity has calledElement
    if (bo.$type === 'bpmn:CallActivity') {
      if (!bo.calledElement) {
        errors.push({
          elementId: bo.id,
          elementName: bo.name,
          message: 'CallActivity must reference a workflow',
          severity: 'error',
        });
      }
    }

    // Check gateways have outgoing flows
    if (
      bo.$type === 'bpmn:ExclusiveGateway' ||
      bo.$type === 'bpmn:ParallelGateway' ||
      bo.$type === 'bpmn:InclusiveGateway'
    ) {
      const outgoing = bo.outgoing || [];
      if (outgoing.length < 2) {
        errors.push({
          elementId: bo.id,
          elementName: bo.name,
          message: 'Gateway should have at least 2 outgoing flows',
          severity: 'warning',
        });
      }
    }

    // Check sequence flows from exclusive gateways have conditions
    if (bo.$type === 'bpmn:SequenceFlow') {
      const source = bo.sourceRef;
      if (source?.$type === 'bpmn:ExclusiveGateway') {
        // Check if this is the default flow
        const isDefault = source.default?.id === bo.id;

        if (!isDefault && !bo.conditionExpression) {
          errors.push({
            elementId: bo.id,
            elementName: bo.name,
            message:
              'Sequence flow from exclusive gateway should have a condition',
            severity: 'warning',
          });
        }
      }
    }
  });

  return errors;
}

/**
 * Validate input mappings for a task
 */
export function validateInputMappings(
  element: ModdleElement,
  inputSchema: any,
  inputValues: Record<string, any>,
): ValidationError[] {
  const errors: ValidationError[] = [];

  if (!inputSchema || !inputSchema.properties) {
    return errors;
  }

  const bo = element.businessObject;

  // Check required fields
  const required = inputSchema.required || [];
  required.forEach((fieldName: string) => {
    const value = inputValues[fieldName];
    if (value === undefined || value === null || value === '') {
      errors.push({
        elementId: bo.id,
        elementName: bo.name,
        message: `Required input field '${fieldName}' is missing`,
        severity: 'error',
      });
    }
  });

  // Check type compatibility for mapped values
  Object.entries(inputValues).forEach(([fieldName, value]) => {
    if (typeof value === 'string' && value.startsWith('{{')) {
      // This is a mapped value - we can't validate type at design time
      // Type validation will happen at runtime
    } else {
      // Direct value - validate type
      const fieldSchema = inputSchema.properties[fieldName];
      if (fieldSchema) {
        const expectedType = fieldSchema.type;
        const actualType = typeof value;

        if (expectedType === 'number' && actualType !== 'number') {
          errors.push({
            elementId: bo.id,
            elementName: bo.name,
            message: `Field '${fieldName}' expects type '${expectedType}' but got '${actualType}'`,
            severity: 'error',
          });
        }
      }
    }
  });

  return errors;
}
