/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * XyBpmnViewerWithProperties Component
 *
 * Combines XyBpmnViewer with ExecutionDetailsPanel using Cloudscape SplitPanel.
 * Uses metadataMap from the xyflow parser instead of bpmn-js elementRegistry.
 */

import { useState, useEffect, useMemo } from 'react';
import {
  SplitPanel,
  Tabs,
  Container,
  Box,
  SpaceBetween,
  Header,
  StatusIndicator,
  Link,
} from '@cloudscape-design/components';
import { useNavigate } from '@tanstack/react-router';
import {
  XyBpmnViewer,
  type BpmnElementMetadata,
} from '../XyBpmnViewer/index.js';
import { useAppLayout } from '../../hooks/useAppLayout.js';
import { formatDuration } from '../../utils/format-duration.js';
import { TASK_TYPE_LABELS } from '../XyBpmnViewer/nodes/shared.js';
import { useTranslation } from 'react-i18next';

interface ExecutionItem {
  id: string;
  elementId: string;
  name?: string;
  type: string;
  status: 'enter' | 'start' | 'end' | 'wait' | 'error' | 'terminated';
  startedAt?: string;
  endedAt?: string;
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  error?: string;
  taskToken?: string;
  engineName?: string;
  extensionSlot?: string;
  childInstanceId?: string;
  calledWorkflowId?: string;
  calledWorkflowVersion?: string;
}

interface ExecutionState {
  instanceId: string;
  workflowId: string;
  workflowVersion: string;
  status: 'running' | 'end' | 'terminated' | 'wait';
  data: Record<string, unknown>;
  items: ExecutionItem[];
  startedAt: string;
  endedAt?: string;
}

interface XyBpmnViewerWithPropertiesProps {
  xml: string;
  executionState: ExecutionState | null;
  onError?: (error: Error) => void;
  selectedElementId?: string | null;
  onElementSelected?: (elementId: string | null) => void;
}

// Interface for element configuration extracted from metadata
interface ElementConfiguration {
  elementType: string;
  implementation?: string;
  inputMappings: Array<{
    name: string;
    type: 'input' | 'output';
    source: string;
    value: unknown;
    target?: string;
  }>;
  outputMappings: Array<{
    name: string;
    type: 'input' | 'output';
    source: string;
    value: unknown;
    target?: string;
  }>;
  callActivityInputMappings?: Array<{
    source: string;
    target: string;
    isExpression: boolean;
  }>;
  callActivityOutputMappings?: Array<{
    source: string;
    target: string;
  }>;
  calledElement?: { workflowName: string; versionId: string };
  conditionExpression?: string;
  documentation?: string;
}

function getElementType(bpmnType: string): string {
  return TASK_TYPE_LABELS[bpmnType] || bpmnType;
}

export function XyBpmnViewerWithProperties({
  xml,
  executionState,
  onError,
  selectedElementId: controlledSelectedElementId,
  onElementSelected,
}: XyBpmnViewerWithPropertiesProps) {
  const [metadataMap, setMetadataMap] = useState<Map<
    string,
    BpmnElementMetadata
  > | null>(null);

  // Support both controlled and uncontrolled modes
  const [internalSelectedElementId, setInternalSelectedElementId] = useState<
    string | null
  >(null);

  const selectedElementId =
    controlledSelectedElementId !== undefined
      ? controlledSelectedElementId
      : internalSelectedElementId;

  const setSelectedElementId = (elementId: string | null) => {
    setInternalSelectedElementId(elementId);
    onElementSelected?.(elementId);
  };

  const [activeTabId, setActiveTabId] = useState('details');
  const { setSplitPanel, setSplitPanelOpen } = useAppLayout();
  const { t } = useTranslation('bpmn-viewer');
  const navigate = useNavigate();

  // Find execution item for selected element
  const selectedExecutionItem = useMemo(() => {
    if (!selectedElementId || !executionState?.items) return null;
    return executionState.items.find(
      (item) => item.elementId === selectedElementId,
    );
  }, [selectedElementId, executionState?.items]);

  // Extract CallActivity metadata from execution state data (childInstanceId etc.)
  const callActivityMetadata = useMemo(() => {
    if (!selectedElementId || !executionState?.data) return null;
    const elemData = executionState.data[selectedElementId] as
      | Record<string, unknown>
      | undefined;
    const metadata = elemData?.$metadata as Record<string, unknown> | undefined;
    if (!metadata) return null;
    return {
      childInstanceId: metadata.childInstanceId as string | undefined,
      calledWorkflowId: metadata.calledWorkflowId as string | undefined,
      calledWorkflowVersion: metadata.calledWorkflowVersion as
        | string
        | undefined,
    };
  }, [selectedElementId, executionState?.data]);

  // Extract element configuration from metadata map
  const elementConfiguration = useMemo((): ElementConfiguration | null => {
    if (!metadataMap || !selectedElementId) return null;

    const metadata = metadataMap.get(selectedElementId);
    if (!metadata) return null;

    return {
      elementType: metadata.bpmnType,
      implementation: metadata.implementation,
      inputMappings: metadata.inputMappings.filter((m) => m.type === 'input'),
      outputMappings: metadata.inputMappings.filter((m) => m.type === 'output'),
      callActivityInputMappings: metadata.callActivityInputMappings,
      callActivityOutputMappings: metadata.callActivityOutputMappings,
      calledElement: metadata.calledElement,
      conditionExpression: metadata.conditionExpression,
      documentation: metadata.documentation,
    };
  }, [metadataMap, selectedElementId]);

  // Get status indicator
  const getStatusIndicator = (status: ExecutionItem['status']) => {
    switch (status) {
      case 'end':
        return (
          <StatusIndicator type="success">
            {t('status.completed')}
          </StatusIndicator>
        );
      case 'start':
      case 'enter':
        return (
          <StatusIndicator type="in-progress">
            {t('status.running')}
          </StatusIndicator>
        );
      case 'wait':
        return (
          <StatusIndicator type="pending">
            {t('status.waiting')}
          </StatusIndicator>
        );
      case 'error':
        return (
          <StatusIndicator type="error">{t('status.failed')}</StatusIndicator>
        );
      case 'terminated':
        return (
          <StatusIndicator type="stopped">
            {t('status.terminated')}
          </StatusIndicator>
        );
      default:
        return <StatusIndicator type="info">{status}</StatusIndicator>;
    }
  };

  const getDuration = (item: ExecutionItem) => {
    if (!item.startedAt) return null;
    return formatDuration(item.startedAt, item.endedAt);
  };

  // Build the details panel content
  const detailsPanelContent = useMemo(() => {
    if (!selectedElementId) {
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

    if (!selectedExecutionItem) {
      return (
        <SpaceBetween size="l">
          <Container>
            <SpaceBetween size="m">
              <Box>
                <Box variant="awsui-key-label">{t('element.elementId')}</Box>
                <Box>{selectedElementId}</Box>
              </Box>
              <Box>
                <Box variant="awsui-key-label">{t('element.type')}</Box>
                <Box>
                  {elementConfiguration
                    ? getElementType(elementConfiguration.elementType)
                    : t('element.unknown')}
                </Box>
              </Box>
              <Box>
                <Box variant="awsui-key-label">
                  {t('element.migrationStatus')}
                </Box>
                <StatusIndicator type="stopped">
                  {t('element.notExecuted')}
                </StatusIndicator>
              </Box>
              {elementConfiguration?.documentation && (
                <Box>
                  <Box variant="awsui-key-label">
                    {t('element.description')}
                  </Box>
                  <Box>{elementConfiguration.documentation}</Box>
                </Box>
              )}
            </SpaceBetween>
          </Container>

          {elementConfiguration?.elementType === 'bpmn:SequenceFlow' &&
            elementConfiguration.conditionExpression && (
              <Container
                header={<Header variant="h3">{t('condition.title')}</Header>}
              >
                <Box>
                  <Box variant="awsui-key-label">
                    {t('condition.expression')}
                  </Box>
                  <pre
                    style={{
                      background: 'var(--color-background-code-default)',
                      padding: '8px 12px',
                      borderRadius: '4px',
                      overflow: 'auto',
                      fontSize: '12px',
                      margin: '4px 0 0 0',
                    }}
                  >
                    {elementConfiguration.conditionExpression}
                  </pre>
                </Box>
              </Container>
            )}

          {elementConfiguration?.elementType === 'bpmn:ServiceTask' && (
            <Container
              header={<Header variant="h3">{t('serviceTask.title')}</Header>}
            >
              <SpaceBetween size="m">
                <Box>
                  <Box variant="awsui-key-label">
                    {t('serviceTask.implementation')}
                  </Box>
                  <Box>
                    <code
                      style={{
                        background: 'var(--color-background-code-default)',
                        padding: '2px 6px',
                        borderRadius: '4px',
                        fontSize: '13px',
                      }}
                    >
                      {elementConfiguration.implementation ||
                        t('serviceTask.notConfigured')}
                    </code>
                  </Box>
                </Box>
                {elementConfiguration.inputMappings.length > 0 && (
                  <Box>
                    <Box variant="awsui-key-label">
                      {t('serviceTask.inputMappings')}
                    </Box>
                    <SpaceBetween size="xs">
                      {elementConfiguration.inputMappings.map(
                        (mapping, idx) => (
                          <Box key={idx}>
                            <code
                              style={{
                                background:
                                  'var(--color-background-code-default)',
                                padding: '2px 6px',
                                borderRadius: '4px',
                                fontSize: '12px',
                              }}
                            >
                              {mapping.name} &larr; {String(mapping.value)}
                            </code>
                          </Box>
                        ),
                      )}
                    </SpaceBetween>
                  </Box>
                )}
              </SpaceBetween>
            </Container>
          )}

          {elementConfiguration?.elementType === 'bpmn:CallActivity' && (
            <Container
              header={<Header variant="h3">{t('callActivity.title')}</Header>}
            >
              <SpaceBetween size="m">
                <Box>
                  <Box variant="awsui-key-label">
                    {t('callActivity.calledWorkflow')}
                  </Box>
                  <Box>
                    <code
                      style={{
                        background: 'var(--color-background-code-default)',
                        padding: '2px 6px',
                        borderRadius: '4px',
                        fontSize: '13px',
                      }}
                    >
                      {elementConfiguration.calledElement?.workflowName ||
                        t('callActivity.notConfigured')}
                      {elementConfiguration.calledElement?.versionId &&
                        `:${elementConfiguration.calledElement.versionId}`}
                    </code>
                  </Box>
                </Box>
                {elementConfiguration.calledElement?.workflowName && (
                  <Box>
                    <Link
                      onFollow={(e) => {
                        e.preventDefault();
                        navigate({
                          to: '/workflows/$workflowId/versions/$version',
                          params: {
                            workflowId:
                              elementConfiguration.calledElement!.workflowName,
                            version:
                              elementConfiguration.calledElement!.versionId ||
                              'latest',
                          },
                        });
                      }}
                    >
                      {t('callActivity.viewWorkflow')}
                    </Link>
                  </Box>
                )}
              </SpaceBetween>
            </Container>
          )}
        </SpaceBetween>
      );
    }

    return (
      <Tabs
        activeTabId={activeTabId}
        onChange={({ detail }) => setActiveTabId(detail.activeTabId)}
        tabs={[
          {
            id: 'details',
            label: t('tabs.details'),
            content: (
              <SpaceBetween size="l">
                <Container>
                  <SpaceBetween size="m">
                    <Box>
                      <Box variant="awsui-key-label">
                        {t('details.taskName')}
                      </Box>
                      <Box>
                        {selectedExecutionItem.name ||
                          selectedExecutionItem.elementId}
                      </Box>
                    </Box>
                    <Box>
                      <Box variant="awsui-key-label">{t('details.status')}</Box>
                      {getStatusIndicator(selectedExecutionItem.status)}
                    </Box>
                    <Box>
                      <Box variant="awsui-key-label">{t('element.type')}</Box>
                      <Box>
                        {elementConfiguration
                          ? getElementType(elementConfiguration.elementType)
                          : selectedExecutionItem.type}
                      </Box>
                    </Box>
                    {elementConfiguration?.documentation && (
                      <Box>
                        <Box variant="awsui-key-label">
                          {t('element.description')}
                        </Box>
                        <Box>{elementConfiguration.documentation}</Box>
                      </Box>
                    )}
                    {selectedExecutionItem.taskToken && (
                      <Box>
                        <Link
                          href={`/tasks/${selectedExecutionItem.taskToken}`}
                          variant="primary"
                        >
                          {t('details.viewTaskDetails')}
                        </Link>
                      </Box>
                    )}
                  </SpaceBetween>
                </Container>

                {elementConfiguration?.elementType === 'bpmn:ServiceTask' && (
                  <Container
                    header={
                      <Header variant="h3">{t('serviceTask.title')}</Header>
                    }
                  >
                    <SpaceBetween size="m">
                      <Box>
                        <Box variant="awsui-key-label">
                          {t('serviceTask.implementation')}
                        </Box>
                        <Box>
                          <code
                            style={{
                              background:
                                'var(--color-background-code-default)',
                              padding: '2px 6px',
                              borderRadius: '4px',
                              fontSize: '13px',
                            }}
                          >
                            {elementConfiguration.implementation ||
                              t('serviceTask.notConfigured')}
                          </code>
                        </Box>
                      </Box>
                      {elementConfiguration.inputMappings.length > 0 && (
                        <Box>
                          <Box variant="awsui-key-label">
                            {t('serviceTask.inputMappings')}
                          </Box>
                          <SpaceBetween size="xs">
                            {elementConfiguration.inputMappings.map(
                              (mapping, idx) => (
                                <Box key={idx}>
                                  <code
                                    style={{
                                      background:
                                        'var(--color-background-code-default)',
                                      padding: '2px 6px',
                                      borderRadius: '4px',
                                      fontSize: '12px',
                                    }}
                                  >
                                    {mapping.name} &larr;{' '}
                                    {String(mapping.value)}
                                  </code>
                                </Box>
                              ),
                            )}
                          </SpaceBetween>
                        </Box>
                      )}
                      {elementConfiguration.outputMappings.length > 0 && (
                        <Box>
                          <Box variant="awsui-key-label">
                            {t('serviceTask.outputMappings')}
                          </Box>
                          <SpaceBetween size="xs">
                            {elementConfiguration.outputMappings.map(
                              (mapping, idx) => (
                                <Box key={idx}>
                                  <code
                                    style={{
                                      background:
                                        'var(--color-background-code-default)',
                                      padding: '2px 6px',
                                      borderRadius: '4px',
                                      fontSize: '12px',
                                    }}
                                  >
                                    {mapping.name} &rarr;{' '}
                                    {mapping.target
                                      ? `data.${mapping.target}`
                                      : String(mapping.value)}
                                  </code>
                                </Box>
                              ),
                            )}
                          </SpaceBetween>
                        </Box>
                      )}
                    </SpaceBetween>
                  </Container>
                )}

                {elementConfiguration?.elementType === 'bpmn:UserTask' && (
                  <Container
                    header={<Header variant="h3">{t('userTask.title')}</Header>}
                  >
                    <SpaceBetween size="m">
                      {elementConfiguration.inputMappings.length > 0 && (
                        <Box>
                          <Box variant="awsui-key-label">
                            {t('userTask.inputMappings')}
                          </Box>
                          <SpaceBetween size="xs">
                            {elementConfiguration.inputMappings.map(
                              (mapping, idx) => (
                                <Box key={idx}>
                                  <code
                                    style={{
                                      background:
                                        'var(--color-background-code-default)',
                                      padding: '2px 6px',
                                      borderRadius: '4px',
                                      fontSize: '12px',
                                    }}
                                  >
                                    {mapping.name} &larr;{' '}
                                    {String(mapping.value)}
                                  </code>
                                </Box>
                              ),
                            )}
                          </SpaceBetween>
                        </Box>
                      )}
                      {elementConfiguration.outputMappings.length > 0 && (
                        <Box>
                          <Box variant="awsui-key-label">
                            {t('userTask.outputMappings')}
                          </Box>
                          <SpaceBetween size="xs">
                            {elementConfiguration.outputMappings.map(
                              (mapping, idx) => (
                                <Box key={idx}>
                                  <code
                                    style={{
                                      background:
                                        'var(--color-background-code-default)',
                                      padding: '2px 6px',
                                      borderRadius: '4px',
                                      fontSize: '12px',
                                    }}
                                  >
                                    {mapping.name} &rarr;{' '}
                                    {mapping.target
                                      ? `data.${mapping.target}`
                                      : String(mapping.value)}
                                  </code>
                                </Box>
                              ),
                            )}
                          </SpaceBetween>
                        </Box>
                      )}
                      {elementConfiguration.inputMappings.length === 0 &&
                        elementConfiguration.outputMappings.length === 0 && (
                          <Box color="text-body-secondary">
                            {t('userTask.noMappings')}
                          </Box>
                        )}
                    </SpaceBetween>
                  </Container>
                )}

                {elementConfiguration?.elementType === 'bpmn:CallActivity' && (
                  <Container
                    header={
                      <Header variant="h3">{t('callActivity.title')}</Header>
                    }
                  >
                    <SpaceBetween size="m">
                      <Box>
                        <Box variant="awsui-key-label">
                          {t('callActivity.calledWorkflow')}
                        </Box>
                        <Box>
                          <code
                            style={{
                              background:
                                'var(--color-background-code-default)',
                              padding: '2px 6px',
                              borderRadius: '4px',
                              fontSize: '13px',
                            }}
                          >
                            {elementConfiguration.calledElement?.workflowName ||
                              t('callActivity.notConfigured')}
                            {elementConfiguration.calledElement?.versionId &&
                              `:${elementConfiguration.calledElement.versionId}`}
                          </code>
                        </Box>
                      </Box>
                      {callActivityMetadata?.childInstanceId && (
                        <Box>
                          <Box variant="awsui-key-label">
                            {t('callActivity.childExecution')}
                          </Box>
                          <Link
                            onFollow={(e) => {
                              e.preventDefault();
                              navigate({
                                to: '/migrations/$executionId/execution',
                                params: {
                                  executionId:
                                    callActivityMetadata.childInstanceId!,
                                },
                              });
                            }}
                          >
                            {t('callActivity.viewExecution')}
                          </Link>
                        </Box>
                      )}
                      {!callActivityMetadata?.childInstanceId &&
                        elementConfiguration.calledElement?.workflowName && (
                          <Box>
                            <Link
                              onFollow={(e) => {
                                e.preventDefault();
                                navigate({
                                  to: '/workflows/$workflowId/versions/$version',
                                  params: {
                                    workflowId:
                                      callActivityMetadata?.calledWorkflowId ||
                                      elementConfiguration.calledElement!
                                        .workflowName,
                                    version:
                                      callActivityMetadata?.calledWorkflowVersion ||
                                      elementConfiguration.calledElement!
                                        .versionId ||
                                      'latest',
                                  },
                                });
                              }}
                            >
                              {t('callActivity.viewWorkflow')}
                            </Link>
                          </Box>
                        )}
                      {elementConfiguration.callActivityInputMappings &&
                        elementConfiguration.callActivityInputMappings.length >
                          0 && (
                          <Box>
                            <Box variant="awsui-key-label">
                              {t('callActivity.inputMappings')}
                            </Box>
                            <SpaceBetween size="xs">
                              {elementConfiguration.callActivityInputMappings.map(
                                (mapping, idx) => (
                                  <Box key={idx}>
                                    <code
                                      style={{
                                        background:
                                          'var(--color-background-code-default)',
                                        padding: '2px 6px',
                                        borderRadius: '4px',
                                        fontSize: '12px',
                                      }}
                                    >
                                      {mapping.target} &larr; {mapping.source}
                                    </code>
                                  </Box>
                                ),
                              )}
                            </SpaceBetween>
                          </Box>
                        )}
                      {elementConfiguration.callActivityOutputMappings &&
                        elementConfiguration.callActivityOutputMappings.length >
                          0 && (
                          <Box>
                            <Box variant="awsui-key-label">
                              {t('callActivity.outputMappings')}
                            </Box>
                            <SpaceBetween size="xs">
                              {elementConfiguration.callActivityOutputMappings.map(
                                (mapping, idx) => (
                                  <Box key={idx}>
                                    <code
                                      style={{
                                        background:
                                          'var(--color-background-code-default)',
                                        padding: '2px 6px',
                                        borderRadius: '4px',
                                        fontSize: '12px',
                                      }}
                                    >
                                      {mapping.target} &larr; {mapping.source}
                                    </code>
                                  </Box>
                                ),
                              )}
                            </SpaceBetween>
                          </Box>
                        )}
                    </SpaceBetween>
                  </Container>
                )}

                {elementConfiguration?.elementType === 'bpmn:SequenceFlow' &&
                  elementConfiguration.conditionExpression && (
                    <Container
                      header={
                        <Header variant="h3">{t('condition.title')}</Header>
                      }
                    >
                      <Box>
                        <Box variant="awsui-key-label">
                          {t('condition.expression')}
                        </Box>
                        <pre
                          style={{
                            background: 'var(--color-background-code-default)',
                            padding: '8px 12px',
                            borderRadius: '4px',
                            overflow: 'auto',
                            fontSize: '12px',
                            margin: '4px 0 0 0',
                          }}
                        >
                          {elementConfiguration.conditionExpression}
                        </pre>
                      </Box>
                    </Container>
                  )}

                {selectedExecutionItem.startedAt && (
                  <Container
                    header={<Header variant="h3">{t('timing.title')}</Header>}
                  >
                    <SpaceBetween size="m">
                      <Box>
                        <Box variant="awsui-key-label">
                          {t('timing.started')}
                        </Box>
                        <Box>
                          {new Date(
                            selectedExecutionItem.startedAt,
                          ).toLocaleString()}
                        </Box>
                      </Box>
                      {selectedExecutionItem.endedAt && (
                        <>
                          <Box>
                            <Box variant="awsui-key-label">
                              {t('timing.ended')}
                            </Box>
                            <Box>
                              {new Date(
                                selectedExecutionItem.endedAt,
                              ).toLocaleString()}
                            </Box>
                          </Box>
                          <Box>
                            <Box variant="awsui-key-label">
                              {t('timing.duration')}
                            </Box>
                            <Box>{getDuration(selectedExecutionItem)}</Box>
                          </Box>
                        </>
                      )}
                    </SpaceBetween>
                  </Container>
                )}

                {selectedExecutionItem.status === 'error' &&
                  selectedExecutionItem.error && (
                    <Container
                      header={<Header variant="h3">{t('error.title')}</Header>}
                    >
                      <SpaceBetween size="s">
                        <Box color="text-status-error">
                          <pre
                            style={{
                              background:
                                'var(--color-background-status-error)',
                              padding: '12px',
                              borderRadius: '4px',
                              overflow: 'auto',
                              fontSize: '12px',
                              whiteSpace: 'pre-wrap',
                            }}
                          >
                            {selectedExecutionItem.error}
                          </pre>
                        </Box>
                        <Box color="text-body-secondary">
                          {t('error.taskFailedGuidance')}
                        </Box>
                      </SpaceBetween>
                    </Container>
                  )}
              </SpaceBetween>
            ),
          },
          {
            id: 'data',
            label: t('tabs.data'),
            content: (() => {
              const isStartEvent =
                elementConfiguration?.elementType === 'bpmn:StartEvent';
              const workflowInput = executionState?.data?.$input as
                | Record<string, unknown>
                | undefined;
              const inputData = isStartEvent
                ? workflowInput
                : selectedExecutionItem.input;
              const outputData = isStartEvent
                ? undefined
                : selectedExecutionItem.output;

              return (
                <SpaceBetween size="l">
                  <Container
                    header={<Header variant="h3">{t('data.input')}</Header>}
                  >
                    {inputData && Object.keys(inputData).length > 0 ? (
                      <pre
                        style={{
                          background:
                            'var(--color-background-container-content)',
                          padding: '12px',
                          borderRadius: '4px',
                          overflow: 'auto',
                          fontSize: '12px',
                          margin: 0,
                        }}
                      >
                        {JSON.stringify(inputData, null, 2)}
                      </pre>
                    ) : (
                      <Box color="text-body-secondary">{t('data.noInput')}</Box>
                    )}
                  </Container>
                  <Container
                    header={<Header variant="h3">{t('data.output')}</Header>}
                  >
                    {outputData && Object.keys(outputData).length > 0 ? (
                      <pre
                        style={{
                          background:
                            'var(--color-background-container-content)',
                          padding: '12px',
                          borderRadius: '4px',
                          overflow: 'auto',
                          fontSize: '12px',
                          margin: 0,
                        }}
                      >
                        {JSON.stringify(outputData, null, 2)}
                      </pre>
                    ) : (
                      <Box color="text-body-secondary">
                        {t('data.noOutput')}
                      </Box>
                    )}
                  </Container>
                </SpaceBetween>
              );
            })(),
          },
        ]}
      />
    );
  }, [
    selectedElementId,
    selectedExecutionItem,
    activeTabId,
    executionState?.data,
    elementConfiguration,
    t,
  ]);

  const splitPanelTitle = useMemo(() => {
    if (!selectedElementId) return t('panel.title');
    if (selectedExecutionItem) {
      return selectedExecutionItem.name || selectedExecutionItem.elementId;
    }
    return selectedElementId;
  }, [selectedElementId, selectedExecutionItem, t]);

  // Update split panel content
  useEffect(() => {
    setSplitPanel(
      <SplitPanel header={splitPanelTitle}>{detailsPanelContent}</SplitPanel>,
    );
    return () => {
      setSplitPanel(undefined);
    };
  }, [detailsPanelContent, splitPanelTitle, setSplitPanel]);

  useEffect(() => {
    if (selectedElementId) {
      setSplitPanelOpen(true);
    }
  }, [selectedElementId, setSplitPanelOpen]);

  useEffect(() => {
    return () => {
      setSplitPanelOpen(false);
    };
  }, [setSplitPanelOpen]);

  // Convert executionState to the format expected by XyBpmnViewer
  const viewerExecutionState = useMemo(() => {
    if (!executionState) return undefined;
    return {
      instanceId: executionState.instanceId,
      status: executionState.status,
      data: executionState.data,
      items: executionState.items,
    };
  }, [executionState]);

  return (
    <XyBpmnViewer
      xml={xml}
      onError={onError}
      onViewerReady={setMetadataMap}
      executionState={viewerExecutionState}
      onElementSelect={setSelectedElementId}
      selectedElementId={selectedElementId}
    />
  );
}
