/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Output Schema Tab Component
 *
 * Manages workflow output schema (for end events)
 * Auto-saves with debounce when schema changes
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type Modeler from 'bpmn-js/lib/Modeler';
import type { ModdleElement } from 'bpmn-js/lib/model/Types';
import {
  Box,
  Container,
  Header,
  SpaceBetween,
  Alert,
  Textarea,
  StatusIndicator,
} from '@cloudscape-design/components';

interface OutputSchemaTabProps {
  element: ModdleElement | null;
  modeler: Modeler;
  readonly?: boolean;
  workflowId?: string;
  outputSchema?: any;
  onSchemaChange?: (schema: any) => void;
}

export function OutputSchemaTab({
  element,
  modeler,
  readonly = false,
  workflowId,
  outputSchema,
  onSchemaChange,
}: OutputSchemaTabProps) {
  const { t } = useTranslation('bpmn-properties');
  const [schemaText, setSchemaText] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>(
    'idle',
  );
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const lastSavedRef = useRef<string>('');

  // Load schema when it changes (from external source)
  useEffect(() => {
    const newSchemaText = outputSchema
      ? JSON.stringify(outputSchema, null, 2)
      : JSON.stringify(
          {
            type: 'object',
            properties: {},
            required: [],
          },
          null,
          2,
        );

    // Only update if different from what we have (avoid overwriting user edits)
    if (newSchemaText !== lastSavedRef.current) {
      setSchemaText(newSchemaText);
      lastSavedRef.current = newSchemaText;
    }
  }, [outputSchema]);

  // Auto-save with debounce
  const saveSchema = useCallback(
    (text: string) => {
      try {
        const parsed = JSON.parse(text);
        setError('');
        setSaveStatus('saving');
        onSchemaChange?.(parsed);
        lastSavedRef.current = text;

        // Show saved status briefly
        setTimeout(() => {
          setSaveStatus('saved');
          setTimeout(() => setSaveStatus('idle'), 1500);
        }, 100);
      } catch (err) {
        setError('Invalid JSON: ' + (err as Error).message);
        setSaveStatus('idle');
      }
    },
    [onSchemaChange],
  );

  const handleTextChange = (newText: string) => {
    setSchemaText(newText);

    // Clear any existing timer
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    // Set new debounce timer (500ms)
    debounceTimerRef.current = setTimeout(() => {
      saveSchema(newText);
    }, 500);
  };

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  if (!element) {
    return (
      <Box textAlign="center" padding="l" color="text-body-secondary">
        {t('outputSchema.noElementSelected')}
      </Box>
    );
  }

  return (
    <Container>
      <SpaceBetween size="m">
        <Alert type="info">{t('outputSchema.infoAlert')}</Alert>

        <Box>
          <SpaceBetween size="xs" direction="horizontal" alignItems="center">
            <Box variant="awsui-key-label">
              {t('outputSchema.schemaEditor')}
            </Box>
            {saveStatus === 'saving' && (
              <StatusIndicator type="loading">
                {t('outputSchema.saving')}
              </StatusIndicator>
            )}
            {saveStatus === 'saved' && (
              <StatusIndicator type="success">
                {t('outputSchema.saved')}
              </StatusIndicator>
            )}
          </SpaceBetween>
        </Box>

        <Textarea
          value={schemaText}
          onChange={({ detail }) => handleTextChange(detail.value)}
          rows={20}
          disabled={readonly}
          placeholder={t('outputSchema.placeholder')}
        />

        {error && <Alert type="error">{error}</Alert>}

        <Container
          header={
            <Header variant="h3">{t('outputSchema.exampleTitle')}</Header>
          }
        >
          <pre
            style={{
              background: 'var(--color-background-container-content)',
              padding: '12px',
              borderRadius: '4px',
              overflow: 'auto',
              fontSize: '12px',
            }}
          >
            {JSON.stringify(
              {
                type: 'object',
                properties: {
                  status: {
                    type: 'string',
                    description: 'The final status of the workflow',
                  },
                  result: {
                    type: 'object',
                    description: 'The workflow result data',
                  },
                },
                required: ['status'],
              },
              null,
              2,
            )}
          </pre>
        </Container>
      </SpaceBetween>
    </Container>
  );
}
