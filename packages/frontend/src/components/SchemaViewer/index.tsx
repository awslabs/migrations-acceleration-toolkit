/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Read-only JSON Schema viewer built on @stoplight/json-schema-viewer, with a
 * raw-JSON toggle. Mosaic's stylesheet is a global CSS reset, so it is injected
 * inside an `@scope (.mat-schema-viewer)` block (see mosaic-scoped-styles.ts)
 * and the viewer is wrapped in that class, keeping the reset from leaking into
 * the Cloudscape app. prism-global seeds the Prism global the code viewer needs.
 */
import './prism-global';
import { useMemo, useState } from 'react';
import {
  Box,
  CopyToClipboard,
  SpaceBetween,
  Toggle,
} from '@cloudscape-design/components';
import {
  JsonSchemaViewer,
  type JSONSchema,
} from '@stoplight/json-schema-viewer';
import { Provider as MosaicProvider } from '@stoplight/mosaic';
import { useTranslation } from 'react-i18next';
import {
  ensureScopedMosaicStyles,
  SCHEMA_VIEWER_SCOPE_CLASS,
} from './mosaic-scoped-styles';

export interface SchemaViewerProps {
  schema: unknown;
  defaultRaw?: boolean;
}

export function SchemaViewer({
  schema,
  defaultRaw = false,
}: SchemaViewerProps) {
  const { t } = useTranslation('workflows');
  const [raw, setRaw] = useState(defaultRaw);
  ensureScopedMosaicStyles();
  const rawText = useMemo(() => JSON.stringify(schema, null, 2), [schema]);
  const isRenderable =
    !!schema && typeof schema === 'object' && !Array.isArray(schema);
  if (schema == null)
    return <Box color="text-body-secondary">{t('version.schemaEmpty')}</Box>;
  return (
    <SpaceBetween size="s">
      <Box float="right">
        <SpaceBetween size="xs" direction="horizontal">
          <Toggle
            checked={raw}
            onChange={({ detail }) => setRaw(detail.checked)}
          >
            {t('version.schemaViewRaw')}
          </Toggle>
          <CopyToClipboard
            variant="icon"
            copySuccessText={t('version.schemaCopySuccess')}
            copyErrorText={t('version.schemaCopyError')}
            textToCopy={rawText}
          />
        </SpaceBetween>
      </Box>
      {raw || !isRenderable ? (
        <pre
          style={{
            background: 'var(--color-background-container-content)',
            padding: '12px',
            borderRadius: '4px',
            overflow: 'auto',
            fontSize: '12px',
            margin: 0,
            maxHeight: '300px',
          }}
        >
          {rawText}
        </pre>
      ) : (
        // Scopes Mosaic's styles (see mosaic-scoped-styles.ts).
        // Left padding nudges the root caret to align with the heading.
        <div className={SCHEMA_VIEWER_SCOPE_CLASS} style={{ paddingLeft: 8 }}>
          <MosaicProvider>
            <JsonSchemaViewer
              schema={schema as JSONSchema}
              viewMode="read"
              defaultExpandedDepth={2}
              hideExamples
            />
          </MosaicProvider>
        </div>
      )}
    </SpaceBetween>
  );
}
