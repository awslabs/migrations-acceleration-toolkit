/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * XmlEditor Component
 *
 * Wraps Cloudscape's CodeEditor with XML validation (via fast-xml-parser)
 * and gutter error highlighting. Resizable out of the box.
 */
import ace from 'ace-code';
import 'ace-code/esm-resolver';
import { useState } from 'react';
import Button from '@cloudscape-design/components/button';
import SpaceBetween from '@cloudscape-design/components/space-between';
import CodeEditor, {
  CodeEditorProps,
} from '@cloudscape-design/components/code-editor';
import { useTranslation } from 'react-i18next';
import { useAceAnnotations } from '../../hooks/useAceAnnotations';
import { safeFormatXml } from '../../utils/bpmn-xml-utils';

interface XmlEditorProps {
  /** Current XML value */
  value: string;
  /** Called when the XML content changes */
  onChange: (value: string) => void;
  /** Initial height in pixels (default: 500) */
  initialHeight?: number;
}

export function XmlEditor({
  value,
  onChange,
  initialHeight = 500,
}: XmlEditorProps) {
  const { t } = useTranslation('workflows');
  const [height, setHeight] = useState(initialHeight);
  const [preferences, setPreferences] = useState<
    CodeEditorProps['preferences']
  >({ wrapLines: true, theme: 'dawn' });

  const { containerRef } = useAceAnnotations(value);

  return (
    <SpaceBetween size="s">
      <div ref={containerRef}>
        <CodeEditor
          ace={ace}
          value={value}
          language="xml"
          onDelayedChange={({ detail }) => onChange(detail.value)}
          preferences={preferences}
          onPreferencesChange={({ detail }) => setPreferences(detail)}
          onEditorContentResize={({ detail }) => setHeight(detail.height)}
          loading={false}
          editorContentHeight={height}
        />
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button
          formAction="none"
          iconName="edit"
          onClick={() => onChange(safeFormatXml(value))}
        >
          {t('codeEditor.format')}
        </Button>
      </div>
    </SpaceBetween>
  );
}
