/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Enhanced Properties Panel Component
 *
 * Main properties panel with tabbed interface for configuring BPMN elements.
 * Dynamically shows/hides tabs based on element type.
 */

import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type Modeler from 'bpmn-js/lib/Modeler';
import type { ModdleElement } from 'bpmn-js/lib/model/Types';
import {
  Tabs,
  Container,
  Header,
  Box,
  SpaceBetween,
} from '@cloudscape-design/components';
import { getElementType } from '../../utils/bpmn-xml-utils';
import { GeneralTab } from './GeneralTab.js';
import { ImplementationTab } from './ImplementationTab.js';
import { TaskInputTab } from './TaskInputTab.js';
import { InputSchemaTab } from './InputSchemaTab.js';
import { OutputSchemaTab } from './OutputSchemaTab.js';
import { OutputMappingTab } from './OutputMappingTab.js';
import { TaskOutputMappingTab } from './TaskOutputMappingTab.js';
import { ConditionsTab } from './ConditionsTab.js';
import { GatewayTab } from './GatewayTab.js';
import { CallActivityTab } from './CallActivityTab.js';

interface EnhancedPropertiesPanelProps {
  /** bpmn-js Modeler instance */
  modeler: Modeler;
  /** Read-only mode */
  readonly?: boolean;
  /** Workflow ID for schema fetching */
  workflowId?: string;
  /** Workflow input schema */
  inputSchema?: any;
  /** Workflow output schema */
  outputSchema?: any;
  /** Callback when input schema changes */
  onInputSchemaChange?: (schema: any) => void;
  /** Callback when output schema changes */
  onOutputSchemaChange?: (schema: any) => void;
}

export function EnhancedPropertiesPanel({
  modeler,
  readonly = false,
  workflowId,
  inputSchema,
  outputSchema,
  onInputSchemaChange,
  onOutputSchemaChange,
}: EnhancedPropertiesPanelProps) {
  const { t } = useTranslation('bpmn-properties');
  const [selectedElement, setSelectedElement] = useState<ModdleElement | null>(
    null,
  );
  const [elementName, setElementName] = useState<string>('');
  const [elementDocumentation, setElementDocumentation] = useState<string>('');
  const [activeTabId, setActiveTabId] = useState<string>('general');

  // Listen for element selection changes
  useEffect(() => {
    if (!modeler) return;

    const eventBus = modeler.get('eventBus') as any;
    const selection = modeler.get('selection') as any;

    const handleSelectionChange = () => {
      const selected = selection.get() as ModdleElement[];
      if (selected && selected.length > 0) {
        const element = selected[0] as ModdleElement;
        setSelectedElement(element);

        // Load element properties
        const businessObject = element.businessObject;
        setElementName(businessObject.name || '');

        // Get documentation
        const documentation = businessObject.documentation?.[0]?.text || '';
        setElementDocumentation(documentation);
      } else {
        setSelectedElement(null);
        setElementName('');
        setElementDocumentation('');
      }
    };

    // Initial selection
    handleSelectionChange();

    // Listen for selection changes
    eventBus.on('selection.changed', handleSelectionChange);

    return () => {
      eventBus.off('selection.changed', handleSelectionChange);
    };
  }, [modeler]);

  // Update element name
  const handleNameChange = (name: string) => {
    setElementName(name);

    if (selectedElement) {
      const modeling = modeler.get('modeling') as any;
      modeling.updateProperties(selectedElement, {
        name,
      });
    }
  };

  // Update element documentation
  const handleDocumentationChange = (text: string) => {
    setElementDocumentation(text);

    if (selectedElement) {
      const modeling = modeler.get('modeling') as any;
      const moddle = modeler.get('moddle') as any;
      const businessObject = selectedElement.businessObject;

      // Create or update documentation
      let documentation = businessObject.documentation;
      if (!documentation || documentation.length === 0) {
        documentation = [moddle.create('bpmn:Documentation', { text })];
      } else {
        documentation[0].text = text;
      }

      modeling.updateProperties(selectedElement, {
        documentation,
      });
    }
  };

  // Determine which tabs to show based on element type
  const getAvailableTabs = () => {
    if (!selectedElement) {
      return ['general'];
    }

    const businessObject = selectedElement.businessObject;
    const type = businessObject.$type;
    const tabs = ['general'];

    // Implementation tab for tasks
    if (
      type === 'bpmn:ServiceTask' ||
      type === 'bpmn:UserTask' ||
      type === 'bpmn:SendTask' ||
      type === 'bpmn:ReceiveTask'
    ) {
      tabs.push('implementation');
    }

    // CallActivity tab for nested workflows
    if (type === 'bpmn:CallActivity') {
      tabs.push('callActivity');
    }

    // Input/Output tab for tasks that accept inputs and CallActivity
    // ReceiveTask does NOT have inputs - it receives data from its send task callback
    if (
      type === 'bpmn:ServiceTask' ||
      type === 'bpmn:UserTask' ||
      type === 'bpmn:SendTask' ||
      type === 'bpmn:CallActivity'
    ) {
      tabs.push('inputOutput');
    }

    // Task Output Mapping tab for tasks that produce outputs
    if (
      type === 'bpmn:ServiceTask' ||
      type === 'bpmn:ReceiveTask' ||
      type === 'bpmn:UserTask'
    ) {
      tabs.push('taskOutputMapping');
    }

    // Input Schema tab for start events
    if (type === 'bpmn:StartEvent') {
      tabs.push('inputSchema');
    }

    // Output Schema and Output Mapping tabs for end events
    if (type === 'bpmn:EndEvent') {
      tabs.push('outputSchema');
      tabs.push('outputMapping');
    }

    // Conditions tab for sequence flows
    if (type === 'bpmn:SequenceFlow') {
      tabs.push('conditions');
    }

    // Gateway tab for gateways
    if (
      type === 'bpmn:ExclusiveGateway' ||
      type === 'bpmn:InclusiveGateway' ||
      type === 'bpmn:ComplexGateway'
    ) {
      tabs.push('gateway');
    }

    return tabs;
  };

  const availableTabs = getAvailableTabs();

  // Build tabs array
  const tabs = [
    {
      id: 'general',
      label: t('tabs.general'),
      content: (
        <GeneralTab
          element={selectedElement}
          name={elementName}
          documentation={elementDocumentation}
          onNameChange={handleNameChange}
          onDocumentationChange={handleDocumentationChange}
          readonly={readonly}
        />
      ),
    },
  ];

  if (availableTabs.includes('implementation')) {
    tabs.push({
      id: 'implementation',
      label: t('tabs.implementation'),
      content: (
        <ImplementationTab
          element={selectedElement}
          modeler={modeler}
          readonly={readonly}
        />
      ),
    });
  }

  if (availableTabs.includes('callActivity')) {
    tabs.push({
      id: 'callActivity',
      label: t('tabs.workflowReference'),
      content: (
        <CallActivityTab
          element={selectedElement}
          modeler={modeler}
          readonly={readonly}
        />
      ),
    });
  }

  if (availableTabs.includes('inputOutput')) {
    tabs.push({
      id: 'inputOutput',
      label: t('tabs.input'),
      content: (
        <TaskInputTab
          element={selectedElement}
          modeler={modeler}
          readonly={readonly}
          workflowId={workflowId}
          workflowInputSchema={inputSchema}
        />
      ),
    });
  }

  if (availableTabs.includes('inputSchema')) {
    tabs.push({
      id: 'inputSchema',
      label: t('tabs.inputSchema'),
      content: (
        <InputSchemaTab
          element={selectedElement}
          modeler={modeler}
          readonly={readonly}
          workflowId={workflowId}
          inputSchema={inputSchema}
          onSchemaChange={onInputSchemaChange}
        />
      ),
    });
  }

  if (availableTabs.includes('outputSchema')) {
    tabs.push({
      id: 'outputSchema',
      label: t('tabs.outputSchema'),
      content: (
        <OutputSchemaTab
          element={selectedElement}
          modeler={modeler}
          readonly={readonly}
          workflowId={workflowId}
          outputSchema={outputSchema}
          onSchemaChange={onOutputSchemaChange}
        />
      ),
    });
  }

  if (availableTabs.includes('outputMapping')) {
    tabs.push({
      id: 'outputMapping',
      label: t('tabs.outputMapping'),
      content: (
        <OutputMappingTab
          element={selectedElement}
          modeler={modeler}
          readonly={readonly}
          workflowId={workflowId}
          workflowInputSchema={inputSchema}
          workflowOutputSchema={outputSchema}
        />
      ),
    });
  }

  if (availableTabs.includes('taskOutputMapping')) {
    tabs.push({
      id: 'taskOutputMapping',
      label: t('tabs.outputMapping'),
      content: (
        <TaskOutputMappingTab
          element={selectedElement}
          modeler={modeler}
          readonly={readonly}
        />
      ),
    });
  }

  if (availableTabs.includes('conditions')) {
    tabs.push({
      id: 'conditions',
      label: t('tabs.conditions'),
      content: (
        <ConditionsTab
          element={selectedElement}
          modeler={modeler}
          readonly={readonly}
        />
      ),
    });
  }

  if (availableTabs.includes('gateway')) {
    tabs.push({
      id: 'gateway',
      label: t('tabs.gateway'),
      content: (
        <GatewayTab
          element={selectedElement}
          modeler={modeler}
          readonly={readonly}
        />
      ),
    });
  }

  // Ensure active tab is valid
  useEffect(() => {
    if (!availableTabs.includes(activeTabId)) {
      setActiveTabId('general');
    }
  }, [availableTabs, activeTabId]);

  if (!selectedElement) {
    return (
      <Container>
        <Box textAlign="center" padding="l" color="text-body-secondary">
          <SpaceBetween size="s">
            <Box variant="strong">{t('panel.noElementSelected')}</Box>
            <Box>{t('panel.noElementDescription')}</Box>
          </SpaceBetween>
        </Box>
      </Container>
    );
  }

  const elementTypeLabel = getElementType(selectedElement);

  return (
    <Container
      header={
        <Header variant="h2" description={elementTypeLabel}>
          {t('panel.title')}
        </Header>
      }
    >
      <Tabs
        activeTabId={activeTabId}
        onChange={({ detail }) => setActiveTabId(detail.activeTabId)}
        tabs={tabs}
      />
    </Container>
  );
}
