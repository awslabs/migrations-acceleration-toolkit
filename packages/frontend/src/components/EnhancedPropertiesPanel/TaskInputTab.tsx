/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Task Input Tab Component
 *
 * Configures input mappings for tasks using JsonSchemaForm.
 * Output mappings to top-level data keys are handled in the separate TaskOutputMappingTab.
 *
 * Supports:
 * - ServiceTask: Fetches sync task schema for input form
 * - SendTask: Fetches async task schema for input form
 * - UserTask: Shows info that no input config needed
 * - ReceiveTask: Shows info about linked send task and output storage
 */

import { useState, useEffect } from 'react';
import { useTranslation, Trans } from 'react-i18next';
import type Modeler from 'bpmn-js/lib/Modeler';
import type { ModdleElement } from 'bpmn-js/lib/model/Types';
import {
  Box,
  Container,
  Header,
  Alert,
  SpaceBetween,
} from '@cloudscape-design/components';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useBackend } from '../../hooks/useBackend';
import {
  getImplementation,
  getCalledElement,
  getInputOutputMappings,
  updateInputOutput,
  getTaskOutputMappings,
} from '../../utils/bpmn-xml-utils';
import { JsonSchemaForm } from '../JsonSchemaForm/index.js';

interface TaskInputTabProps {
  element: ModdleElement | null;
  modeler: Modeler;
  readonly?: boolean;
  workflowId?: string;
  workflowInputSchema?: any;
}

export function TaskInputTab({
  element,
  modeler,
  readonly = false,
  workflowId,
  workflowInputSchema,
}: TaskInputTabProps) {
  const [implementation, setImplementationState] = useState<string>('');
  const [inputValues, setInputValues] = useState<Record<string, any>>({});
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

  // Get element type
  const elementType = element?.businessObject?.$type;
  const isServiceTask = elementType === 'bpmn:ServiceTask';
  const isUserTask = elementType === 'bpmn:UserTask';
  const isSendTask = elementType === 'bpmn:SendTask';
  const isReceiveTask = elementType === 'bpmn:ReceiveTask';
  const isCallActivity = elementType === 'bpmn:CallActivity';

  // Load implementation when element changes
  useEffect(() => {
    if (!element) {
      setImplementationState('');
      setInputValues({});
      return;
    }

    const impl = getImplementation(element);
    setImplementationState(impl || '');

    // Load existing input values from BPMN
    const mappings = getInputOutputMappings(element);
    const inputMappings = mappings.filter((m) => m.type === 'input');
    const values: Record<string, any> = {};
    for (const mapping of inputMappings) {
      // Convert data.xxx format back to {{xxx}} for UI display
      // This handles both data.$input.xxx and data.taskId.xxx formats
      let displayValue = mapping.value;
      if (mapping.source === 'mapped' && typeof mapping.value === 'string') {
        const path = (mapping.value as string).replace(/^data\./, '');
        displayValue = `{{${path}}}`;
      }
      values[mapping.name] = displayValue;
    }
    setInputValues(values);
  }, [element]);

  // Fetch task schema for ServiceTask or UserTask
  const { data: serviceTaskData } = useQuery({
    ...backend.taskDefinitions.get.queryOptions({ name: implementation }),
    enabled: !!implementation && (isServiceTask || isUserTask),
  });

  // Fetch task schema for SendTask (async service - implementation is the service name directly)
  const { data: asyncTaskData } = useQuery({
    ...backend.taskDefinitions.get.queryOptions({ name: implementation }),
    enabled: !!implementation && isSendTask,
  });

  // For CallActivity: parse calledElement to get workflowId and version,
  // then fetch the called workflow's inputSchema
  const calledElementRef =
    isCallActivity && element ? getCalledElement(element) : null;
  const calledWorkflowId = calledElementRef?.workflowName || '';
  const calledVersion = calledElementRef?.versionId || '';

  const { data: calledWorkflowData } = useQuery({
    ...backend.workflows.get.queryOptions({
      workflowId: calledWorkflowId,
      version: calledVersion,
    }),
    enabled: isCallActivity && !!calledWorkflowId && !!calledVersion,
  });

  // Get the appropriate input schema based on element type
  const inputSchema =
    isServiceTask || isUserTask
      ? serviceTaskData?.task?.inputSchema
      : isSendTask
        ? asyncTaskData?.task?.inputSchema
        : isCallActivity
          ? calledWorkflowData?.version?.inputSchema
          : null;

  // Build available outputs from workflow inputs, preceding tasks, and data variables from output mappings
  useEffect(() => {
    if (!element || (!implementation && !isCallActivity)) {
      setAvailableOutputs([]);
      return;
    }

    const outputs: Array<{
      taskId: string;
      taskName: string;
      outputs: Record<string, any>;
      isPreceding?: boolean;
    }> = [];

    // Add workflow inputs
    if (workflowInputSchema?.properties) {
      const workflowInputs: Record<string, any> = {};
      for (const [key, value] of Object.entries(
        workflowInputSchema.properties,
      )) {
        workflowInputs[key] = {
          ...(value as any),
          description: `Workflow Input: ${(value as any).description || key}`,
        };
      }
      if (Object.keys(workflowInputs).length > 0) {
        outputs.push({
          taskId: '',
          taskName: t('taskInput.workflowInputs'),
          outputs: workflowInputs,
          isPreceding: true,
        });
      }
    }

    // Get all tasks in the diagram
    const elementRegistry = modeler.get('elementRegistry') as any;
    const allElements = elementRegistry.getAll();

    // Helper to check if a task precedes current element
    const isPrecedingTask = (taskId: string): boolean => {
      const visited = new Set<string>();
      const queue: string[] = [taskId];

      while (queue.length > 0) {
        const currentId = queue.shift()!;
        if (currentId === element.id) return true;
        if (visited.has(currentId)) continue;
        visited.add(currentId);

        const currentElement = elementRegistry.get(currentId);
        if (!currentElement) continue;

        const outgoing = currentElement.businessObject.outgoing || [];
        for (const flow of outgoing) {
          if (flow.targetRef?.id) {
            queue.push(flow.targetRef.id);
          }
        }
      }
      return false;
    };

    // Collect data variables from output mappings of preceding tasks
    const dataVariables: Record<string, any> = {};
    for (const el of allElements) {
      const bo = el.businessObject;
      if (el.id === element.id) continue;

      // Only consider preceding tasks
      if (!isPrecedingTask(el.id)) continue;

      // Get output mappings for this task
      const taskOutputMappings = getTaskOutputMappings(el);
      for (const mapping of taskOutputMappings) {
        // Add each mapped target as a data variable
        dataVariables[mapping.target] = {
          type: 'any',
          description: `Data variable mapped from ${bo.name || el.id}.output.${mapping.name}`,
        };
      }
    }

    // Add data variables as a source if any exist
    if (Object.keys(dataVariables).length > 0) {
      outputs.push({
        taskId: '$data',
        taskName: t('taskInput.dataVariables'),
        outputs: dataVariables,
        isPreceding: true,
      });
    }

    // Find all tasks with implementations
    // Include ServiceTask, UserTask, ReceiveTask (NOT SendTask - send tasks don't produce outputs)
    const tasksToFetch: Array<{
      id: string;
      name: string;
      impl: string;
      type: string;
      isPreceding: boolean;
    }> = [];

    for (const el of allElements) {
      const bo = el.businessObject;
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
          isPreceding: isPrecedingTask(el.id),
        });
      }

      // Include CallActivity elements (use calledElement instead of implementation)
      if (isCallAct && bo.calledElement) {
        tasksToFetch.push({
          id: el.id,
          name: bo.name || el.id,
          impl: bo.calledElement, // calledElement in workflowId:version format
          type: bo.$type,
          isPreceding: isPrecedingTask(el.id),
        });
      }
    }

    // Fetch schemas for all tasks
    Promise.all(
      tasksToFetch.map(async (task) => {
        try {
          let taskInputSchema: any = null;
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
                taskInputSchema = result?.version?.inputSchema;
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
            taskInputSchema = result?.task.inputSchema;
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

          const allOutputs: Record<string, any> = {};

          if (taskInputSchema?.properties) {
            for (const [key, value] of Object.entries(
              taskInputSchema.properties,
            )) {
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
              isPreceding: task.isPreceding,
            };
          }
        } catch (error) {
          console.error(`Error fetching schema for task ${task.name}:`, error);
        }
        return null;
      }),
    ).then((results) => {
      const validOutputs = results.filter(
        (r): r is NonNullable<typeof r> => r !== null,
      );
      setAvailableOutputs([...outputs, ...validOutputs]);
    });
  }, [
    element,
    implementation,
    modeler,
    backend,
    queryClient,
    workflowInputSchema,
  ]);

  // Handle input value changes
  const handleInputChange = (newValues: Record<string, any>) => {
    setInputValues(newValues);

    const mappings = Object.entries(newValues).map(([name, value]) => {
      const isMapped = typeof value === 'string' && value.startsWith('{{');

      // Convert {{path}} to data.path for the orchestrator
      let bpmnValue = value;
      if (isMapped) {
        const path = (value as string).slice(2, -2); // Remove {{ and }}
        bpmnValue = `data.${path}`;
      }

      return {
        name,
        type: 'input' as const,
        source: isMapped ? 'mapped' : 'direct',
        value: bpmnValue,
      };
    });

    updateInputOutput(element!, modeler, mappings);
  };

  if (!element) {
    return (
      <Container>
        <Box textAlign="center" padding="l" color="text-body-secondary">
          {t('taskInput.noElementDescription')}
        </Box>
      </Container>
    );
  }

  if (!implementation && !isCallActivity) {
    return (
      <Container>
        <Alert type="info">{t('taskInput.noImplementation')}</Alert>
      </Container>
    );
  }

  // For CallActivity without a called workflow selected, show a helpful message
  if (isCallActivity && !calledWorkflowId) {
    return (
      <Container>
        <Alert type="info">
          Select a workflow in the Workflow Reference tab first to configure
          input mappings.
        </Alert>
      </Container>
    );
  }

  if (isReceiveTask) {
    // Find the linked send task for display
    const elementRegistry = modeler.get('elementRegistry') as any;
    const sendTask = elementRegistry.get(implementation);
    const sendTaskName = sendTask?.businessObject?.name || implementation;

    return (
      <Container>
        <Alert type="success">
          <SpaceBetween size="xs">
            <Box variant="strong">{t('taskInput.receiveTask.title')}</Box>
            <Box>
              <Trans
                i18nKey="taskInput.receiveTask.description"
                ns="bpmn-properties"
                values={{ sendTaskName }}
                components={{ strong: <strong /> }}
              />
            </Box>
            <Box>{t('taskInput.receiveTask.outputStorage')}</Box>
            <Box color="text-status-info">
              <code>
                data.{element.businessObject.id}.output.{'<fieldName>'}
              </code>
            </Box>
            <Box fontSize="body-s" color="text-body-secondary">
              {t('taskInput.receiveTask.outputReference')}
            </Box>
          </SpaceBetween>
        </Alert>
      </Container>
    );
  }

  return (
    <Container
      header={
        <Header variant="h3" description={t('taskInput.description')}>
          {t('taskInput.title')}
        </Header>
      }
    >
      {inputSchema ? (
        <>
          <Alert type="info">{t('taskInput.infoAlert')}</Alert>
          <JsonSchemaForm
            schema={inputSchema}
            value={inputValues}
            onChange={handleInputChange}
            availableOutputs={availableOutputs}
            readonly={readonly}
          />
        </>
      ) : (
        <Box color="text-body-secondary">{t('taskInput.loadingSchema')}</Box>
      )}
    </Container>
  );
}
