/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * SchemaSection
 *
 * Presents a definition's input and output schemas side by side, always
 * showing both "Input schema" and "Output schema" headings. When a schema is
 * unset it renders an info message instead of the viewer, so the layout stays
 * consistent across the version page and the workflow designer.
 */
import {
  Box,
  ColumnLayout,
  Container,
  Header,
} from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';

import { SchemaViewer } from './index';

export interface SchemaSectionProps {
  inputSchema: unknown;
  outputSchema: unknown;
}

export function SchemaSection({
  inputSchema,
  outputSchema,
}: SchemaSectionProps) {
  const { t } = useTranslation('workflows');
  return (
    <ColumnLayout columns={2}>
      <Container
        header={<Header variant="h3">{t('version.inputSchema')}</Header>}
      >
        {inputSchema ? (
          <SchemaViewer schema={inputSchema} />
        ) : (
          <Box color="text-body-secondary">{t('version.noInputSchema')}</Box>
        )}
      </Container>
      <Container
        header={<Header variant="h3">{t('version.outputSchema')}</Header>}
      >
        {outputSchema ? (
          <SchemaViewer schema={outputSchema} />
        ) : (
          <Box color="text-body-secondary">{t('version.noOutputSchema')}</Box>
        )}
      </Container>
    </ColumnLayout>
  );
}
