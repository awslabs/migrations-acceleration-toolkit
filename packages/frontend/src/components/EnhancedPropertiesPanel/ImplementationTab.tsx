/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Implementation Tab Component
 *
 * Provides type-specific service/task selector based on element type:
 * - ServiceTask: Shows sync service selector dropdown
 * - UserTask: Shows user task selector dropdown
 * - SendTask: Shows async service selector dropdown (creates message definition)
 * - ReceiveTask: Shows preceding send task selector dropdown (links via messageRef)
 *
 * Updates the BPMN element's implementation property when selection changes.
 */

import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type Modeler from 'bpmn-js/lib/Modeler';
import type { ModdleElement } from 'bpmn-js/lib/model/Types';
import {
  Box,
  Container,
  FormField,
  Select,
  SelectProps,
  SpaceBetween,
  Alert,
  Header,
  StatusIndicator,
} from '@cloudscape-design/components';
import { useQuery } from '@tanstack/react-query';
import { useBackend } from '../../hooks/useBackend';
import {
  getImplementation,
  setImplementation,
  ensureMessageDefinition,
  setMessageRef,
} from '../../utils/bpmn-xml-utils';

interface ImplementationTabProps {
  element: ModdleElement | null;
  modeler: Modeler;
  readonly?: boolean;
}

export function ImplementationTab({
  element,
  modeler,
  readonly = false,
}: ImplementationTabProps) {
  const [selectedImplementation, setSelectedImplementation] =
    useState<SelectProps.Option | null>(null);
  const [elementType, setElementType] = useState<string>('');
  const backend = useBackend();
  const { t } = useTranslation('bpmn-properties');

  // Determine element type and load existing implementation
  useEffect(() => {
    if (!element) {
      setSelectedImplementation(null);
      setElementType('');
      return;
    }

    const businessObject = element.businessObject;
    const type = businessObject.$type;
    setElementType(type);

    // Load existing implementation
    const existingImpl = getImplementation(element);
    if (existingImpl) {
      // For receive tasks, the implementation is a send task element ID
      if (type === 'bpmn:ReceiveTask') {
        const elementRegistry = modeler.get('elementRegistry') as any;
        const sendTask = elementRegistry.get(existingImpl);
        if (sendTask) {
          setSelectedImplementation({
            value: existingImpl,
            label: sendTask.businessObject.name || existingImpl,
            description: `Send Task: ${getImplementation(sendTask)}`,
          });
        } else {
          setSelectedImplementation({
            value: existingImpl,
            label: existingImpl,
          });
        }
      }
      // For other task types, use implementation as-is
      else {
        setSelectedImplementation({
          value: existingImpl,
          label: existingImpl,
        });
      }
    } else {
      setSelectedImplementation(null);
    }
  }, [element, modeler]);

  // Fetch sync services for ServiceTask
  const {
    data: syncTasks,
    isLoading: syncLoading,
    error: syncError,
  } = useQuery({
    ...backend.taskDefinitions.list.queryOptions({ type: 'sync' }),
    enabled: elementType === 'bpmn:ServiceTask',
  });

  // Fetch user tasks for UserTask
  const {
    data: userTasks,
    isLoading: userLoading,
    error: userError,
  } = useQuery({
    ...backend.taskDefinitions.list.queryOptions({ type: 'user' }),
    enabled: elementType === 'bpmn:UserTask',
  });

  // Fetch async services for SendTask
  const {
    data: asyncTasks,
    isLoading: asyncLoading,
    error: asyncError,
  } = useQuery({
    ...backend.taskDefinitions.list.queryOptions({ type: 'async' }),
    enabled: elementType === 'bpmn:SendTask',
  });

  // Handle implementation selection
  const handleImplementationChange = (option: SelectProps.Option) => {
    setSelectedImplementation(option);

    if (!element || !option.value) return;

    // For SendTask, set implementation directly and create message definition
    if (elementType === 'bpmn:SendTask') {
      setImplementation(element, modeler, option.value);

      // Create message definition for this send task.
      // Message ID includes the send task element ID to scope it per-task.
      const messageId = `Message_${option.value}_${element.id}`;
      ensureMessageDefinition(modeler, messageId);
      setMessageRef(element, modeler, messageId);
    }
    // For ReceiveTask, link to the selected send task
    else if (elementType === 'bpmn:ReceiveTask') {
      const sendTaskId = option.value;
      setImplementation(element, modeler, sendTaskId);

      // Find the send task element
      const elementRegistry = modeler.get('elementRegistry') as any;
      const sendTask = elementRegistry.get(sendTaskId);

      if (sendTask) {
        const sendImpl = getImplementation(sendTask);
        if (sendImpl) {
          // Create/reuse message definition scoped to the send task
          const messageId = `Message_${sendImpl}_${sendTaskId}`;
          ensureMessageDefinition(modeler, messageId);

          // Link both tasks to the same message
          setMessageRef(sendTask, modeler, messageId);
          setMessageRef(element, modeler, messageId);
        }
      }
    }
    // For other task types, just set implementation
    else {
      setImplementation(element, modeler, option.value);
    }
  };

  // Render based on element type
  const renderSelector = () => {
    switch (elementType) {
      case 'bpmn:ServiceTask':
        return renderServiceSelector();
      case 'bpmn:UserTask':
        return renderUserTaskSelector();
      case 'bpmn:SendTask':
        return renderAsyncServiceSelector();
      case 'bpmn:ReceiveTask':
        return renderReceiveTaskSelector();
      default:
        return <Alert type="info">{t('implementation.unsupportedType')}</Alert>;
    }
  };

  const renderServiceSelector = () => {
    if (syncError) {
      return (
        <Alert type="error">
          {t('implementation.service.loadError', { error: syncError?.message })}
        </Alert>
      );
    }

    const options: SelectProps.Option[] =
      syncTasks?.tasks.map((task) => ({
        value: task.name,
        label: task.name,
        description: task.description,
      })) || [];

    return (
      <FormField
        label={t('implementation.service.label')}
        description={t('implementation.service.description')}
        stretch
      >
        <Select
          selectedOption={selectedImplementation}
          onChange={({ detail }) =>
            handleImplementationChange(detail.selectedOption)
          }
          options={options}
          placeholder={t('implementation.service.placeholder')}
          filteringType="auto"
          statusType={syncLoading ? 'loading' : 'finished'}
          empty={t('implementation.service.empty')}
          disabled={readonly}
        />
        {selectedImplementation && (
          <Box margin={{ top: 's' }}>
            <ServiceDetails
              serviceName={selectedImplementation.value!}
              backend={backend}
            />
          </Box>
        )}
      </FormField>
    );
  };

  const renderUserTaskSelector = () => {
    if (userError) {
      return (
        <Alert type="error">
          {t('implementation.userTask.loadError', {
            error: userError?.message,
          })}
        </Alert>
      );
    }

    const options: SelectProps.Option[] =
      userTasks?.tasks.map((task) => ({
        value: task.name,
        label: task.name,
        description: task.description,
      })) || [];

    return (
      <FormField
        label={t('implementation.userTask.label')}
        description={t('implementation.userTask.description')}
        stretch
      >
        <Select
          selectedOption={selectedImplementation}
          onChange={({ detail }) =>
            handleImplementationChange(detail.selectedOption)
          }
          options={options}
          placeholder={t('implementation.userTask.placeholder')}
          filteringType="auto"
          statusType={userLoading ? 'loading' : 'finished'}
          empty={t('implementation.userTask.empty')}
          disabled={readonly}
        />
      </FormField>
    );
  };

  const renderAsyncServiceSelector = () => {
    if (asyncError) {
      return (
        <Alert type="error">
          {t('implementation.asyncService.loadError', {
            error: asyncError?.message,
          })}
        </Alert>
      );
    }

    const options: SelectProps.Option[] =
      asyncTasks?.tasks.map((task) => ({
        value: task.name,
        label: task.name,
        description: task.description,
      })) || [];

    return (
      <FormField
        label={t('implementation.asyncService.label')}
        description={t('implementation.asyncService.description')}
        stretch
      >
        <Select
          selectedOption={selectedImplementation}
          onChange={({ detail }) =>
            handleImplementationChange(detail.selectedOption)
          }
          options={options}
          placeholder={t('implementation.asyncService.placeholder')}
          filteringType="auto"
          statusType={asyncLoading ? 'loading' : 'finished'}
          empty={t('implementation.asyncService.empty')}
          disabled={readonly}
        />
        {selectedImplementation && (
          <Box margin={{ top: 's' }}>
            <Alert type="info">{t('implementation.asyncService.hint')}</Alert>
          </Box>
        )}
      </FormField>
    );
  };

  const renderReceiveTaskSelector = () => {
    // Find all send tasks in the diagram
    const elementRegistry = modeler.get('elementRegistry') as any;
    const allElements = elementRegistry.getAll();

    // Helper function to check if sourceElement precedes targetElement in the flow
    const isPreceding = (sourceId: string, targetId: string): boolean => {
      const visited = new Set<string>();
      const queue: string[] = [sourceId];

      while (queue.length > 0) {
        const currentId = queue.shift()!;

        if (currentId === targetId) {
          return true;
        }

        if (visited.has(currentId)) {
          continue;
        }
        visited.add(currentId);

        const currentElement = elementRegistry.get(currentId);
        if (!currentElement) continue;

        const outgoing = currentElement.businessObject.outgoing || [];
        for (const flow of outgoing) {
          const targetRef = flow.targetRef;
          if (targetRef && targetRef.id) {
            queue.push(targetRef.id);
          }
        }
      }

      return false;
    };

    const sendTasks = allElements
      .filter((el: any) => el.businessObject.$type === 'bpmn:SendTask')
      .filter((el: any) => getImplementation(el))
      .map((el: any) => {
        const precedes = element ? isPreceding(el.id, element.id) : false;
        return {
          value: el.id,
          label: el.businessObject.name || el.id,
          description: `Send Task: ${getImplementation(el)}`,
          disabled: !precedes,
          tags: precedes
            ? undefined
            : [t('implementation.receiveTask.notPredecessor')],
        };
      });

    if (sendTasks.length === 0) {
      return (
        <Alert type="warning">
          {t('implementation.receiveTask.noSendTasks')}
        </Alert>
      );
    }

    return (
      <FormField
        label={t('implementation.receiveTask.label')}
        description={t('implementation.receiveTask.description')}
        stretch
      >
        <Select
          selectedOption={selectedImplementation}
          onChange={({ detail }) =>
            handleImplementationChange(detail.selectedOption)
          }
          options={sendTasks}
          placeholder={t('implementation.receiveTask.placeholder')}
          filteringType="auto"
          empty={t('implementation.receiveTask.empty')}
          disabled={readonly}
        />
        {selectedImplementation && (
          <Box margin={{ top: 's' }}>
            <Alert type="success">{t('implementation.receiveTask.hint')}</Alert>
          </Box>
        )}
      </FormField>
    );
  };

  if (!element) {
    return (
      <Container>
        <Box textAlign="center" padding="l" color="text-body-secondary">
          {t('implementation.noElementDescription')}
        </Box>
      </Container>
    );
  }

  return (
    <Container
      header={<Header variant="h3">{t('implementation.title')}</Header>}
    >
      <SpaceBetween size="m">{renderSelector()}</SpaceBetween>
    </Container>
  );
}

// Service details component
function ServiceDetails({
  serviceName,
  backend,
}: {
  serviceName: string;
  backend: ReturnType<typeof useBackend>;
}) {
  const { t } = useTranslation('bpmn-properties');
  const { data: taskData, isLoading } = useQuery({
    ...backend.taskDefinitions.get.queryOptions({ name: serviceName }),
    enabled: !!serviceName,
  });

  if (isLoading) {
    return (
      <StatusIndicator type="loading">
        {t('implementation.serviceDetails.loadingSchema')}
      </StatusIndicator>
    );
  }

  if (!taskData?.task) {
    return null;
  }

  const { inputSchema, outputSchema } = taskData.task;

  return (
    <Container>
      <SpaceBetween size="s">
        <div>
          <Box variant="awsui-key-label">
            {t('implementation.serviceDetails.inputSchema')}
          </Box>
          <Box fontSize="body-s" color="text-body-secondary">
            {t('implementation.serviceDetails.parameters', {
              count: Object.keys(inputSchema?.properties || {}).length,
            })}
          </Box>
        </div>
        <div>
          <Box variant="awsui-key-label">
            {t('implementation.serviceDetails.outputSchema')}
          </Box>
          <Box fontSize="body-s" color="text-body-secondary">
            {t('implementation.serviceDetails.fields', {
              count: Object.keys(outputSchema?.properties || {}).length,
            })}
          </Box>
        </div>
      </SpaceBetween>
    </Container>
  );
}
