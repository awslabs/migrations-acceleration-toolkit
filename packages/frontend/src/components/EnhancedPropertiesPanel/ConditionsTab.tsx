/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Conditions Tab Component
 *
 * Manages conditional flow expressions for sequence flows
 */

import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type Modeler from 'bpmn-js/lib/Modeler';
import type { ModdleElement } from 'bpmn-js/lib/model/Types';
import {
  Box,
  Container,
  FormField,
  SpaceBetween,
  Alert,
  Textarea,
} from '@cloudscape-design/components';

interface ConditionsTabProps {
  element: ModdleElement | null;
  modeler: Modeler;
  readonly?: boolean;
}

export function ConditionsTab({
  element,
  modeler,
  readonly = false,
}: ConditionsTabProps) {
  const { t } = useTranslation('bpmn-properties');
  const [conditionExpression, setConditionExpression] = useState<string>('');

  // Load condition when element changes
  useEffect(() => {
    if (!element) {
      setConditionExpression('');
      return;
    }

    const businessObject = element.businessObject;
    const condition = businessObject.conditionExpression;
    setConditionExpression(condition?.body || '');
  }, [element]);

  // Update condition expression
  const handleConditionChange = (expression: string) => {
    setConditionExpression(expression);

    if (!element) return;

    const modeling = modeler.get('modeling') as any;
    const moddle = modeler.get('moddle') as any;

    if (expression) {
      const conditionExpression = moddle.create('bpmn:FormalExpression', {
        body: expression,
      });

      modeling.updateProperties(element, {
        conditionExpression,
      });
    } else {
      modeling.updateProperties(element, {
        conditionExpression: undefined,
      });
    }
  };

  if (!element) {
    return (
      <Box textAlign="center" padding="l" color="text-body-secondary">
        {t('panel.noElementShort')}
      </Box>
    );
  }

  return (
    <Container>
      <SpaceBetween size="m">
        <Alert type="info">
          Define a JavaScript expression that determines whether this flow
          should be taken. The expression should return a boolean value. You can
          reference workflow data using <code>data.*</code> syntax.
        </Alert>

        <FormField
          label={t('conditions.label')}
          description={t('conditions.description')}
          stretch
        >
          <Textarea
            value={conditionExpression}
            onChange={({ detail }) => handleConditionChange(detail.value)}
            rows={6}
            placeholder={t('conditions.placeholder')}
            disabled={readonly}
          />
        </FormField>

        <Alert type="warning">
          <SpaceBetween size="xs">
            <Box variant="strong">{t('conditions.examplesTitle')}</Box>
            <Box>
              <code>data.amount {'>'} 100</code> -{' '}
              {t('conditions.exampleAmount')}
            </Box>
            <Box>
              <code>data.status === 'approved'</code> -{' '}
              {t('conditions.exampleStatus')}
            </Box>
            <Box>
              <code>data.Task_1.output.valid === true</code> -{' '}
              {t('conditions.exampleTaskOutput')}
            </Box>
          </SpaceBetween>
        </Alert>
      </SpaceBetween>
    </Container>
  );
}
