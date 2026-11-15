/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Migration Details Panel Component
 *
 * Shows detailed information about task migration.
 */

import type { ModdleElement } from 'bpmn-js/lib/model/Types';
import { formatDuration } from '../../utils/format-duration';
import {
  Box,
  Container,
  Header,
  SpaceBetween,
  ExpandableSection,
  StatusIndicator,
} from '@cloudscape-design/components';

interface ExecutionItem {
  id: string;
  elementId: string;
  name?: string;
  type: string;
  status: 'start' | 'end' | 'wait' | 'error' | 'terminated';
  startedAt?: Date;
  endedAt?: Date;
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  error?: string;
  /** Task token for invoking this item (for user/async tasks). */
  taskToken?: string;
  /** Engine name that executed this task. */
  engineName?: string;
  /** Pilet extension slot name for rendering task UI. */
  extensionSlot?: string;
}

interface ExecutionState {
  instanceId: string;
  workflowId: string;
  workflowVersion: string;
  status: 'running' | 'end' | 'terminated' | 'error';
  data: Record<string, unknown>;
  items: ExecutionItem[];
  startedAt: Date;
  endedAt?: Date;
}

interface ExecutionDetailsPanelProps {
  /** Selected task element */
  element: ModdleElement | null;
  /** Execution state */
  executionState: ExecutionState | null;
}

export function ExecutionDetailsPanel({
  element,
  executionState,
}: ExecutionDetailsPanelProps) {
  if (!element || !executionState) {
    return (
      <Container>
        <Box textAlign="center" padding="l" color="text-body-secondary">
          <SpaceBetween size="s">
            <Box variant="strong">No Element Selected</Box>
            <Box>
              Select an element in the diagram to view migration details
            </Box>
          </SpaceBetween>
        </Box>
      </Container>
    );
  }

  // Find execution item for this element
  const elementId = element.businessObject.id;
  const executionItem = executionState.items.find(
    (item) => item.elementId === elementId,
  );

  if (!executionItem) {
    return (
      <Container>
        <Box textAlign="center" padding="l" color="text-body-secondary">
          <SpaceBetween size="s">
            <Box variant="strong">No Migration Data</Box>
            <Box>This element has not been executed yet</Box>
          </SpaceBetween>
        </Box>
      </Container>
    );
  }

  // Format status
  const getStatusIndicator = (status: ExecutionItem['status']) => {
    switch (status) {
      case 'end':
        return <StatusIndicator type="success">Completed</StatusIndicator>;
      case 'start':
      case 'wait':
        return <StatusIndicator type="in-progress">Running</StatusIndicator>;
      case 'error':
        return <StatusIndicator type="error">Failed</StatusIndicator>;
      case 'terminated':
        return <StatusIndicator type="stopped">Terminated</StatusIndicator>;
      default:
        return <StatusIndicator type="info">{status}</StatusIndicator>;
    }
  };

  // Calculate duration using shared utility
  const getDuration = () => {
    if (!executionItem.startedAt) return null;
    return formatDuration(executionItem.startedAt, executionItem.endedAt);
  };

  return (
    <Container
      header={
        <Header variant="h2" description={executionItem.type}>
          Task Migration Details
        </Header>
      }
    >
      <SpaceBetween size="l">
        {/* Basic Information */}
        <Container>
          <SpaceBetween size="m">
            <Box>
              <Box variant="awsui-key-label">Task Name</Box>
              <Box>{executionItem.name || executionItem.elementId}</Box>
            </Box>

            <Box>
              <Box variant="awsui-key-label">Status</Box>
              {getStatusIndicator(executionItem.status)}
            </Box>

            <Box>
              <Box variant="awsui-key-label">Type</Box>
              <Box>{executionItem.type}</Box>
            </Box>
          </SpaceBetween>
        </Container>

        {/* Timing Information */}
        {executionItem.startedAt && (
          <Container header={<Header variant="h3">Timing</Header>}>
            <SpaceBetween size="m">
              <Box>
                <Box variant="awsui-key-label">Started</Box>
                <Box>{new Date(executionItem.startedAt).toLocaleString()}</Box>
              </Box>

              {executionItem.endedAt && (
                <>
                  <Box>
                    <Box variant="awsui-key-label">Ended</Box>
                    <Box>
                      {new Date(executionItem.endedAt).toLocaleString()}
                    </Box>
                  </Box>

                  <Box>
                    <Box variant="awsui-key-label">Duration</Box>
                    <Box>{getDuration()}</Box>
                  </Box>
                </>
              )}
            </SpaceBetween>
          </Container>
        )}

        {/* Input Data */}
        {executionItem.input && Object.keys(executionItem.input).length > 0 && (
          <ExpandableSection headerText="Input Data" defaultExpanded>
            <pre
              style={{
                background: 'var(--color-background-container-content)',
                padding: '12px',
                borderRadius: '4px',
                overflow: 'auto',
                fontSize: '12px',
              }}
            >
              {JSON.stringify(executionItem.input, null, 2)}
            </pre>
          </ExpandableSection>
        )}

        {/* Output Data */}
        {executionItem.output &&
          Object.keys(executionItem.output).length > 0 && (
            <ExpandableSection headerText="Output Data" defaultExpanded>
              <pre
                style={{
                  background: 'var(--color-background-container-content)',
                  padding: '12px',
                  borderRadius: '4px',
                  overflow: 'auto',
                  fontSize: '12px',
                }}
              >
                {JSON.stringify(executionItem.output, null, 2)}
              </pre>
            </ExpandableSection>
          )}

        {/* Error Information */}
        {executionItem.status === 'error' && executionItem.error && (
          <Container header={<Header variant="h3">Error Details</Header>}>
            <Box color="text-status-error">
              <pre
                style={{
                  background: 'var(--color-background-status-error)',
                  padding: '12px',
                  borderRadius: '4px',
                  overflow: 'auto',
                  fontSize: '12px',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {executionItem.error}
              </pre>
            </Box>
          </Container>
        )}
      </SpaceBetween>
    </Container>
  );
}
