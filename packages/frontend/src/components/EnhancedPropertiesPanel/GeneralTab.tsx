/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * General Tab Component
 *
 * Displays basic element properties (ID, type, name, documentation)
 */

import type { ModdleElement } from 'bpmn-js/lib/model/Types';
import {
  Box,
  Container,
  FormField,
  Input,
  SpaceBetween,
  Textarea,
} from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';
import { getElementType } from '../../utils/bpmn-xml-utils';

interface GeneralTabProps {
  element: ModdleElement | null;
  name: string;
  documentation: string;
  onNameChange: (name: string) => void;
  onDocumentationChange: (documentation: string) => void;
  readonly?: boolean;
}

export function GeneralTab({
  element,
  name,
  documentation,
  onNameChange,
  onDocumentationChange,
  readonly = false,
}: GeneralTabProps) {
  const { t } = useTranslation('bpmn-properties');

  if (!element) {
    return (
      <Box textAlign="center" padding="l" color="text-body-secondary">
        {t('panel.noElementShort')}
      </Box>
    );
  }

  const businessObject = element.businessObject;
  const elementId = businessObject.id;
  const elementType = getElementType(element);

  return (
    <Container>
      <SpaceBetween size="m">
        <FormField label={t('general.elementId')} stretch>
          <Input value={elementId} disabled />
        </FormField>

        <FormField label={t('general.elementType')} stretch>
          <Input value={elementType} disabled />
        </FormField>

        <FormField
          label={t('general.name')}
          description={t('general.nameDescription')}
          stretch
        >
          <Input
            value={name}
            onChange={({ detail }) => onNameChange(detail.value)}
            placeholder={t('general.namePlaceholder')}
            disabled={readonly}
          />
        </FormField>

        <FormField
          label={t('general.documentation')}
          description={t('general.documentationDescription')}
          stretch
        >
          <Textarea
            value={documentation}
            onChange={({ detail }) => onDocumentationChange(detail.value)}
            placeholder={t('general.documentationPlaceholder')}
            rows={6}
            disabled={readonly}
          />
        </FormField>
      </SpaceBetween>
    </Container>
  );
}
