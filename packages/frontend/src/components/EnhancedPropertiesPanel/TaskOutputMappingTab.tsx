/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Task Output Mapping Tab Component
 *
 * Configures output mappings from task outputs to top-level data variables.
 * This enables loop patterns where a task's output can overwrite a variable
 * that is subsequently used as input to an earlier task.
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
  FormField,
  Input,
  Select,
  Button,
  Table,
  SelectProps,
} from '@cloudscape-design/components';
import { useQuery } from '@tanstack/react-query';
import { useBackend } from '../../hooks/useBackend';
import {
  getImplementation,
  getTaskOutputMappings,
  updateTaskOutputMappings,
  type TaskOutputMapping,
} from '../../utils/bpmn-xml-utils';

interface TaskOutputMappingTabProps {
  element: ModdleElement | null;
  modeler: Modeler;
  readonly?: boolean;
}

export function TaskOutputMappingTab({
  element,
  modeler,
  readonly = false,
}: TaskOutputMappingTabProps) {
  const [implementation, setImplementation] = useState<string>('');
  const [outputMappings, setOutputMappings] = useState<TaskOutputMapping[]>([]);
  const [newOutputField, setNewOutputField] =
    useState<SelectProps.Option | null>(null);
  const [newTargetKey, setNewTargetKey] = useState<string>('');

  const backend = useBackend();
  const { t } = useTranslation('bpmn-properties');

  // Get element type
  const elementType = element?.businessObject?.$type;
  const isServiceTask = elementType === 'bpmn:ServiceTask';
  const isUserTask = elementType === 'bpmn:UserTask';
  const isReceiveTask = elementType === 'bpmn:ReceiveTask';

  // Load implementation and output mappings when element changes
  useEffect(() => {
    if (!element) {
      setImplementation('');
      setOutputMappings([]);
      return;
    }

    const impl = getImplementation(element);
    setImplementation(impl || '');

    // Load existing output mappings from BPMN
    const existingOutputMappings = getTaskOutputMappings(element);
    setOutputMappings(existingOutputMappings);
  }, [element]);

  // For ReceiveTask, resolve the async service name from the linked send task
  let asyncServiceName = '';
  if (isReceiveTask && implementation && modeler) {
    const elementRegistry = modeler.get('elementRegistry') as any;
    const sendTask = elementRegistry.get(implementation);
    if (sendTask) {
      const sendImpl = getImplementation(sendTask);
      if (sendImpl) {
        // Send task implementation is the async service name directly
        asyncServiceName = sendImpl;
      }
    }
  }

  // Fetch task schema for ServiceTask or UserTask
  const { data: serviceTaskData } = useQuery({
    ...backend.taskDefinitions.get.queryOptions({ name: implementation }),
    enabled: !!implementation && (isServiceTask || isUserTask),
  });

  // Fetch async service schema for ReceiveTask (via linked send task)
  const { data: asyncTaskData } = useQuery({
    ...backend.taskDefinitions.get.queryOptions({ name: asyncServiceName }),
    enabled: !!asyncServiceName && isReceiveTask,
  });

  // Get the appropriate output schema based on element type
  const outputSchema =
    isServiceTask || isUserTask
      ? serviceTaskData?.task?.outputSchema
      : isReceiveTask
        ? asyncTaskData?.task?.outputSchema
        : null;

  // Get available output fields from task schema
  const outputFields: SelectProps.Option[] = outputSchema?.properties
    ? Object.keys(outputSchema.properties).map((key) => ({
        label: key,
        value: key,
        description: (outputSchema.properties[key] as any)?.description,
      }))
    : [];

  // Handle adding a new output mapping
  const handleAddOutputMapping = () => {
    if (!newOutputField?.value || !newTargetKey.trim()) return;

    // Validate target key doesn't start with $
    if (newTargetKey.startsWith('$')) {
      console.warn('Target key cannot start with $ (reserved prefix)');
      return;
    }

    const newMapping: TaskOutputMapping = {
      name: newOutputField.value,
      target: newTargetKey.trim(),
    };

    const updatedMappings = [...outputMappings, newMapping];
    setOutputMappings(updatedMappings);
    updateTaskOutputMappings(element!, modeler, updatedMappings);

    // Reset form
    setNewOutputField(null);
    setNewTargetKey('');
  };

  // Handle removing an output mapping
  const handleRemoveOutputMapping = (index: number) => {
    const updatedMappings = outputMappings.filter((_, i) => i !== index);
    setOutputMappings(updatedMappings);
    updateTaskOutputMappings(element!, modeler, updatedMappings);
  };

  if (!element) {
    return (
      <Container>
        <Box textAlign="center" padding="l" color="text-body-secondary">
          {t('taskOutputMapping.noElementDescription')}
        </Box>
      </Container>
    );
  }

  if (!implementation) {
    return (
      <Container>
        <Alert type="info">{t('taskOutputMapping.noImplementation')}</Alert>
      </Container>
    );
  }

  if (!outputSchema?.properties) {
    return (
      <Container>
        <Alert type="info">{t('taskOutputMapping.noOutputSchema')}</Alert>
      </Container>
    );
  }

  return (
    <Container
      header={
        <Header variant="h3" description={t('taskOutputMapping.description')}>
          {t('taskOutputMapping.title')}
        </Header>
      }
    >
      <SpaceBetween size="m">
        <Alert type="info">
          <Trans
            i18nKey="taskOutputMapping.infoAlert"
            ns="bpmn-properties"
            components={{ code: <code /> }}
          />
        </Alert>

        {/* Existing mappings table */}
        {outputMappings.length > 0 && (
          <Table
            columnDefinitions={[
              {
                id: 'outputField',
                header: t('taskOutputMapping.outputField'),
                cell: (item: TaskOutputMapping) => (
                  <code>output.{item.name}</code>
                ),
                width: 200,
              },
              {
                id: 'arrow',
                header: '',
                cell: () => '→',
                width: 40,
              },
              {
                id: 'targetKey',
                header: t('taskOutputMapping.targetVariable'),
                cell: (item: TaskOutputMapping) => (
                  <code>data.{item.target}</code>
                ),
                width: 200,
              },
              {
                id: 'actions',
                header: 'Actions',
                cell: (item: TaskOutputMapping) => (
                  <Button
                    variant="icon"
                    iconName="remove"
                    onClick={() =>
                      handleRemoveOutputMapping(outputMappings.indexOf(item))
                    }
                    disabled={readonly}
                    ariaLabel={t('taskOutputMapping.removeMapping')}
                  />
                ),
                width: 80,
              },
            ]}
            items={outputMappings}
            variant="embedded"
            empty={
              <Box textAlign="center" color="text-body-secondary">
                {t('taskOutputMapping.noMappings')}
              </Box>
            }
          />
        )}

        {/* Add new mapping form */}
        {!readonly && (
          <SpaceBetween size="s" direction="horizontal">
            <FormField label={t('taskOutputMapping.outputField')}>
              <Select
                selectedOption={newOutputField}
                onChange={({ detail }) =>
                  setNewOutputField(detail.selectedOption)
                }
                options={outputFields}
                placeholder={t('taskOutputMapping.outputFieldPlaceholder')}
                filteringType="auto"
              />
            </FormField>
            <FormField label={t('taskOutputMapping.targetVariable')}>
              <Input
                value={newTargetKey}
                onChange={({ detail }) => setNewTargetKey(detail.value)}
                placeholder={t('taskOutputMapping.targetPlaceholder')}
              />
            </FormField>
            <FormField label=" ">
              <Button
                onClick={handleAddOutputMapping}
                disabled={!newOutputField?.value || !newTargetKey.trim()}
              >
                {t('taskOutputMapping.addMapping')}
              </Button>
            </FormField>
          </SpaceBetween>
        )}

        {outputMappings.length > 0 && (
          <Box color="text-body-secondary" fontSize="body-s">
            {t('taskOutputMapping.afterCompletes')}{' '}
            {outputMappings.map((m, i) => (
              <span key={i}>
                <code>data.{m.target}</code> = <code>output.{m.name}</code>
                {i < outputMappings.length - 1 ? ', ' : ''}
              </span>
            ))}
          </Box>
        )}
      </SpaceBetween>
    </Container>
  );
}
