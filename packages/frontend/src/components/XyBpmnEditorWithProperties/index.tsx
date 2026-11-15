/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * XyBpmnEditorWithProperties Component
 *
 * Combines XyBpmnEditor with EnhancedPropertiesPanel using Cloudscape SplitPanel.
 * The properties panel receives the real bpmn-js Modeler from the editor
 * (which runs as a headless engine), so all existing tabs work unchanged.
 */

import { useState, useEffect } from 'react';
import type Modeler from 'bpmn-js/lib/Modeler';
import { SplitPanel } from '@cloudscape-design/components';
import { XyBpmnEditor } from '../XyBpmnEditor/index.js';
import { EnhancedPropertiesPanel } from '../EnhancedPropertiesPanel/index.js';
import { useAppLayout } from '../../hooks/useAppLayout.js';

interface XyBpmnEditorWithPropertiesProps {
  xml?: string;
  onXmlChange?: (xml: string) => void;
  onError?: (error: Error) => void;
  workflowId?: string;
  inputSchema?: any;
  outputSchema?: any;
  onInputSchemaChange?: (schema: any) => void;
  onOutputSchemaChange?: (schema: any) => void;
  readonly?: boolean;
}

export function XyBpmnEditorWithProperties({
  xml,
  onXmlChange,
  onError,
  workflowId,
  inputSchema,
  outputSchema,
  onInputSchemaChange,
  onOutputSchemaChange,
  readonly = false,
}: XyBpmnEditorWithPropertiesProps) {
  const [modeler, setModeler] = useState<Modeler | null>(null);
  const { setSplitPanel, setSplitPanelOpen } = useAppLayout();

  useEffect(() => {
    if (!modeler) return;

    setSplitPanel(
      <SplitPanel header="Properties Panel">
        <EnhancedPropertiesPanel
          modeler={modeler}
          readonly={readonly}
          workflowId={workflowId}
          inputSchema={inputSchema}
          outputSchema={outputSchema}
          onInputSchemaChange={onInputSchemaChange}
          onOutputSchemaChange={onOutputSchemaChange}
        />
      </SplitPanel>,
    );
    setSplitPanelOpen(true);

    return () => {
      setSplitPanel(undefined);
      setSplitPanelOpen(false);
    };
  }, [
    modeler,
    readonly,
    workflowId,
    inputSchema,
    outputSchema,
    onInputSchemaChange,
    onOutputSchemaChange,
    setSplitPanel,
    setSplitPanelOpen,
  ]);

  return (
    <XyBpmnEditor
      xml={xml}
      onXmlChange={onXmlChange}
      onError={onError}
      onModelerReady={setModeler}
    />
  );
}
