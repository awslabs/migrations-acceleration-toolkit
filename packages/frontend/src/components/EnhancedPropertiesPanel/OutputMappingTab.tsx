/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Output Mapping Tab Component
 *
 * Allows mapping task/workflow outputs to workflow-level outputs (on End Event).
 * Uses JsonSchemaForm for consistent UX - same as task input configuration.
 * This defines what data the workflow returns when it completes.
 */

import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  SpaceBetween,
  Container,
  Header,
  Box,
  Alert,
} from '@cloudscape-design/components';
import { useBackend } from '../../hooks/useBackend.js';
import { useQueryClient } from '@tanstack/react-query';
import { JsonSchemaForm } from '../JsonSchemaForm/index.js';
import {
  getInputOutputMappings,
  updateInputOutput,
  getTaskOutputMappings,
} from '../../utils/bpmn-xml-utils.js';

interface OutputMappingTabProps {
  element: any;
  modeler: any;
  readonly?: boolean;
  workflowId?: string;
  workflowInputSchema?: any;
  workflowOutputSchema?: any;
}

export function OutputMappingTab({
  element,
  modeler,
  readonly = false,
  workflowId,
  workflowInputSchema,
  workflowOutputSchema,
}: OutputMappingTabProps) {
  const [outputValues, setOutputValues] = useState<Record<string, any>>({});
  const [availableOutputs, setAvailableOutputs] = useState<
    Array<{
      taskId: string;
      taskName: string;
      outputs: Record<string, any>;
      isPreceding?: boolean;
    }>
  >([]);

  const backend = useBackend();
  const queryClient = useQueryClient();
  const { t } = useTranslation('bpmn-properties');

  // Use schemas from props
  const effectiveInputSchema = workflowInputSchema;
  const effectiveOutputSchema = workflowOutputSchema;

  // Load existing output mappings from BPMN
  useEffect(() => {
    if (!element) return;

    const mappings = getInputOutputMappings(element);
    const outputMappings = mappings.filter((m) => m.type === 'output');

    const values: Record<string, any> = {};

    for (const mapping of outputMappings) {
      // The value from BPMN is the expression (e.g., "data.taskId.output.field")
      // For mapped values, we need to convert to {{taskId.output.field}} format
      // For direct values, keep as-is
      if (mapping.source === 'mapped' && mapping.value) {
        // Extract the path after "data." prefix
        const path = mapping.value.toString().replace(/^data\./, '');
        values[mapping.name] = `{{${path}}}`;
      } else {
        values[mapping.name] = mapping.value;
      }
    }

    setOutputValues(values);
  }, [element]);

  // Load available outputs from all tasks in the workflow
  useEffect(() => {
    if (!element || !modeler) return;

    const elementRegistry = modeler.get('elementRegistry');
    const allElements = elementRegistry.getAll();

    const outputs: Array<{
      taskId: string;
      taskName: string;
      outputs: Record<string, any>;
      isPreceding?: boolean;
    }> = [];

    // Add workflow inputs
    // These should be at root level (no taskId prefix) since they're direct workflow inputs
    if (effectiveInputSchema?.properties) {
      const workflowInputs: Record<string, any> = {};

      for (const [key, value] of Object.entries(
        effectiveInputSchema.properties,
      )) {
        workflowInputs[key] = {
          ...(value as any),
          description: `Workflow Input: ${(value as any).description || key}`,
        };
      }

      if (Object.keys(workflowInputs).length > 0) {
        outputs.push({
          taskId: '', // Empty taskId means root level
          taskName: t('taskInput.workflowInputs'),
          outputs: workflowInputs,
          isPreceding: true,
        });
      }
    }

    // Collect data variables from output mappings of all tasks
    const dataVariables: Record<string, any> = {};
    for (const el of allElements) {
      const bo = el.businessObject;
      if (el.id === element.id) continue;

      const taskOutputMappings = getTaskOutputMappings(el);
      for (const mapping of taskOutputMappings) {
        dataVariables[mapping.target] = {
          type: 'any',
          description: `Data variable mapped from ${bo.name || el.id}.output.${mapping.name}`,
        };
      }
    }

    if (Object.keys(dataVariables).length > 0) {
      outputs.push({
        taskId: '$data',
        taskName: t('taskInput.dataVariables'),
        outputs: dataVariables,
        isPreceding: true,
      });
    }

    // Fetch schemas for all tasks
    // Include ServiceTask, UserTask, ReceiveTask (NOT SendTask - send tasks don't produce outputs)
    const tasksToFetch: Array<{
      id: string;
      name: string;
      impl: string;
      type: string;
    }> = [];

    for (const el of allElements) {
      const bo = el.businessObject;

      // Skip current element (end event)
      if (el.id === element.id) continue;

      const isService = bo.$type === 'bpmn:ServiceTask';
      const isUser = bo.$type === 'bpmn:UserTask';
      const isReceive = bo.$type === 'bpmn:ReceiveTask';
      const isCallAct = bo.$type === 'bpmn:CallActivity';

      const impl = bo.implementation;

      // Include service tasks, user tasks, receive tasks (need implementation)
      // Send tasks don't produce outputs - only their corresponding receive tasks do
      if ((isService || isUser || isReceive) && impl) {
        tasksToFetch.push({
          id: el.id,
          name: bo.name || el.id,
          impl,
          type: bo.$type,
        });
      }

      // Include CallActivity elements (use calledElement instead of implementation)
      if (isCallAct && bo.calledElement) {
        tasksToFetch.push({
          id: el.id,
          name: bo.name || el.id,
          impl: bo.calledElement,
          type: bo.$type,
        });
      }
    }

    // Fetch schemas for all tasks
    Promise.all(
      tasksToFetch.map(async (task) => {
        try {
          let inputSchema: any = null;
          let outputSchema: any = null;

          if (task.type === 'bpmn:CallActivity') {
            // For CallActivity: parse calledElement (workflowId:version format)
            // and fetch the called workflow's outputSchema
            const lastColon = task.impl.lastIndexOf(':');
            if (lastColon > 0) {
              const wfId = task.impl.substring(0, lastColon);
              const wfVersion = task.impl.substring(lastColon + 1);
              try {
                const result = await queryClient.fetchQuery(
                  backend.workflows.get.queryOptions({
                    workflowId: wfId,
                    version: wfVersion,
                  }),
                );
                outputSchema = result?.version?.outputSchema;
                inputSchema = result?.version?.inputSchema;
              } catch {
                // Workflow not found — skip
              }
            }
          } else if (
            task.type === 'bpmn:ServiceTask' ||
            task.type === 'bpmn:UserTask'
          ) {
            const result = await queryClient.fetchQuery(
              backend.taskDefinitions.get.queryOptions({ name: task.impl }),
            );
            inputSchema = result?.task.inputSchema;
            outputSchema = result?.task.outputSchema;
          } else if (task.type === 'bpmn:ReceiveTask') {
            // For receive tasks, find the corresponding send task
            const sendTaskId = task.impl; // Implementation stores the send task ID
            const sendTask = allElements.find(
              (el: any) => el.id === sendTaskId,
            );

            if (sendTask) {
              const sendImpl = sendTask.businessObject.implementation;
              if (sendImpl) {
                // Send task implementation is the async service name directly
                const result = await queryClient.fetchQuery(
                  backend.taskDefinitions.get.queryOptions({ name: sendImpl }),
                );
                outputSchema = result?.task.outputSchema;
              }
            }
          }

          // Combine inputs and outputs
          const allOutputs: Record<string, any> = {};

          if (inputSchema?.properties) {
            for (const [key, value] of Object.entries(inputSchema.properties)) {
              allOutputs[`input.${key}`] = {
                ...(value as any),
                description: `Input: ${(value as any).description || key}`,
              };
            }
          }

          if (outputSchema?.properties) {
            for (const [key, value] of Object.entries(
              outputSchema.properties,
            )) {
              allOutputs[`output.${key}`] = {
                ...(value as any),
                description: `Output: ${(value as any).description || key}`,
              };
            }
          }

          if (Object.keys(allOutputs).length > 0) {
            return {
              taskId: task.id,
              taskName: task.name,
              outputs: allOutputs,
              isPreceding: true, // All tasks precede end event
            };
          }
        } catch (error) {
          console.error(
            `[OutputMappingTab] Error fetching schema for task ${task.name}:`,
            error,
          );
        }
        return null;
      }),
    ).then((results) => {
      const validOutputs = results.filter(
        (r): r is NonNullable<typeof r> => r !== null,
      );
      setAvailableOutputs([...outputs, ...validOutputs]);
    });
  }, [element, modeler, effectiveInputSchema, backend, queryClient]);

  // Handle output value changes
  const handleOutputChange = (newValues: Record<string, any>) => {
    setOutputValues(newValues);

    // Get existing mappings to preserve input mappings
    const existingMappings = getInputOutputMappings(element);
    const existingInputMappings = existingMappings.filter(
      (m) => m.type === 'input',
    );

    // Create new output mappings
    const newOutputMappings = Object.entries(newValues).map(([name, value]) => {
      const isMapped = typeof value === 'string' && value.startsWith('{{');

      // Convert {{taskId.output.field}} back to data.taskId.output.field for BPMN
      let bpmnValue = value;
      if (isMapped) {
        const path = value.slice(2, -2); // Remove {{ and }}
        bpmnValue = `data.${path}`;
      }

      return {
        name,
        type: 'output' as const,
        source: isMapped ? 'mapped' : 'direct',
        value: bpmnValue,
      };
    });

    // Combine existing input mappings with new output mappings
    const allMappings = [...existingInputMappings, ...newOutputMappings];

    updateInputOutput(element, modeler, allMappings);
  };

  if (!element) {
    return (
      <Container>
        <Box textAlign="center" padding="l" color="text-body-secondary">
          {t('outputMapping.noElementDescription')}
        </Box>
      </Container>
    );
  }

  if (!effectiveOutputSchema) {
    return (
      <Container>
        <Alert type="info">{t('outputMapping.noOutputSchema')}</Alert>
      </Container>
    );
  }

  return (
    <SpaceBetween size="l">
      <Container
        header={
          <Header variant="h3" description={t('outputMapping.description')}>
            {t('outputMapping.title')}
          </Header>
        }
      >
        <SpaceBetween size="m">
          <Alert type="info">{t('outputMapping.infoAlert')}</Alert>

          <JsonSchemaForm
            schema={effectiveOutputSchema}
            value={outputValues}
            onChange={handleOutputChange}
            availableOutputs={availableOutputs}
            readonly={readonly}
          />
        </SpaceBetween>
      </Container>
    </SpaceBetween>
  );
}
