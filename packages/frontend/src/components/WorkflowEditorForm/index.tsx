/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Button,
  Container,
  ContentLayout,
  ExpandableSection,
  Form,
  FormField,
  Header,
  Input,
  RadioGroup,
  SpaceBetween,
  Tabs,
  Textarea,
  TokenGroup,
} from '@cloudscape-design/components';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { XyBpmnEditorWithProperties } from '../XyBpmnEditorWithProperties/index.js';
import { XmlEditor } from '../XmlEditor/index.js';
import { SchemaSection } from '../SchemaViewer/SchemaSection.js';
import { safeFormatXml } from '../../utils/bpmn-xml-utils';
import {
  useResizableHeight,
  resizeHandleStyle,
  resizeHandleIconStyle,
} from '../../hooks/useResizableHeight';

// Empty BPMN diagram template
export const EMPTY_BPMN = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
                  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
                  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
                  xmlns:di="http://www.omg.org/spec/DD/20100524/DI"
                  id="Definitions_1"
                  targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="Process_1" isExecutable="true">
    <bpmn:startEvent id="StartEvent_1" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="BPMNDiagram_1">
    <bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="Process_1">
      <bpmndi:BPMNShape id="_BPMNShape_StartEvent_2" bpmnElement="StartEvent_1">
        <dc:Bounds x="179" y="159" width="36" height="36" />
      </bpmndi:BPMNShape>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>`;

export interface BpmnDefinition {
  xml: string;
  inputSchema?: any;
  outputSchema?: any;
}

export interface ChangeDetails {
  type: 'patch' | 'minor' | 'major';
  title: string;
  description: string;
}

export interface WorkflowFormData {
  name: string;
  description: string;
  assessment: BpmnDefinition;
  execution: BpmnDefinition;
  tags: string[];
  change: ChangeDetails;
}

export interface WorkflowEditorFormProps {
  mode: 'create' | 'edit';
  initialValues: WorkflowFormData;
  workflowId?: string;
  currentVersion?: string;
  onSubmit: (data: WorkflowFormData) => Promise<void>;
  isSubmitting: boolean;
  errorText?: string;
  onCancel: () => void;
}

export const DEFAULT_FORM_VALUES: WorkflowFormData = {
  name: '',
  description: '',
  assessment: { xml: EMPTY_BPMN },
  execution: { xml: EMPTY_BPMN },
  tags: [],
  change: { type: 'patch', title: '', description: '' },
};

export function WorkflowEditorForm({
  mode,
  initialValues,
  workflowId,
  currentVersion,
  onSubmit,
  isSubmitting,
  errorText,
  onCancel,
}: WorkflowEditorFormProps) {
  const { t } = useTranslation('workflows');
  const prefix = mode;

  const { height: editorHeight, onResizeMouseDown } = useResizableHeight(600);
  const [activeTabId, setActiveTabId] = useState('visual');
  const [bpmnSubTab, setBpmnSubTab] = useState('assessment');

  const [name, setName] = useState(initialValues.name);
  const [description, setDescription] = useState(initialValues.description);
  const [assessment, setAssessment] = useState<BpmnDefinition>(
    initialValues.assessment,
  );
  const [execution, setExecution] = useState<BpmnDefinition>(
    initialValues.execution,
  );
  const [tags, setTags] = useState<string[]>(initialValues.tags);
  const [tagInput, setTagInput] = useState('');
  const [change, setChange] = useState<ChangeDetails>(initialValues.change);

  const reset = useCallback(() => {
    setName(initialValues.name);
    setDescription(initialValues.description);
    setAssessment(initialValues.assessment);
    setExecution(initialValues.execution);
    setTags(initialValues.tags);
    setTagInput('');
    setChange(initialValues.change);
  }, [initialValues]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    await onSubmit({
      name,
      description,
      assessment,
      execution,
      tags,
      change,
    });
  };

  const handleAddTag = () => {
    if (tagInput.trim() && !tags.includes(tagInput.trim())) {
      setTags([...tags, tagInput.trim()]);
      setTagInput('');
    }
  };

  const renderBpmnEditor = (
    definition: BpmnDefinition,
    onDefinitionChange: (d: BpmnDefinition) => void,
    editorWorkflowId?: string,
  ) => (
    <div style={{ marginTop: '16px' }}>
      <div style={{ height: `${editorHeight}px` }}>
        <XyBpmnEditorWithProperties
          xml={definition.xml}
          onXmlChange={(newXml) =>
            onDefinitionChange({ ...definition, xml: safeFormatXml(newXml) })
          }
          workflowId={editorWorkflowId}
          inputSchema={definition.inputSchema}
          outputSchema={definition.outputSchema}
          onInputSchemaChange={(schema) =>
            onDefinitionChange({ ...definition, inputSchema: schema })
          }
          onOutputSchemaChange={(schema) =>
            onDefinitionChange({ ...definition, outputSchema: schema })
          }
        />
      </div>
      <div
        onMouseDown={onResizeMouseDown}
        style={resizeHandleStyle}
        title="Drag to resize"
      >
        <span style={resizeHandleIconStyle}>⋯</span>
      </div>
    </div>
  );

  const renderXmlEditor = (
    definition: BpmnDefinition,
    onDefinitionChange: (d: BpmnDefinition) => void,
  ) => (
    <XmlEditor
      value={definition.xml}
      onChange={(xml) => onDefinitionChange({ ...definition, xml })}
    />
  );

  // Advanced-section preview: a phase's input and output schemas side by side.
  const renderPhaseSchemas = (definition: BpmnDefinition) => (
    <SchemaSection
      inputSchema={definition.inputSchema}
      outputSchema={definition.outputSchema}
    />
  );

  const headerTitle =
    mode === 'create'
      ? t('create.title')
      : t('edit.title', { name: initialValues.name });

  const headerDescription =
    mode === 'create'
      ? t('create.description')
      : currentVersion
        ? t('edit.editingFrom', { version: currentVersion })
        : undefined;

  const submitLabel =
    mode === 'create' ? t('create.createButton') : t('edit.saveAsNewVersion');

  const resetLabel = mode === 'create' ? t('create.clear') : t('edit.reset');

  return (
    <ContentLayout
      header={
        <Header variant="h1" description={headerDescription}>
          {headerTitle}
        </Header>
      }
    >
      <form onSubmit={handleSubmit}>
        <Form
          actions={
            <SpaceBetween size="xs" direction="horizontal">
              <Button formAction="none" onClick={onCancel}>
                {t(`${prefix}.cancel`)}
              </Button>
              <Button formAction="none" onClick={() => reset()}>
                {resetLabel}
              </Button>
              <Button
                variant="primary"
                formAction="submit"
                loading={isSubmitting}
                disabled={!name.trim()}
              >
                {submitLabel}
              </Button>
            </SpaceBetween>
          }
          errorText={errorText}
        >
          <SpaceBetween size="l">
            <Container
              header={
                <Header variant="h2">{t(`${prefix}.basicInformation`)}</Header>
              }
            >
              <SpaceBetween size="m">
                <FormField
                  label={t(`${prefix}.nameLabel`)}
                  description={t(`${prefix}.nameDescription`)}
                  constraintText={t(`${prefix}.nameRequired`)}
                >
                  <Input
                    value={name}
                    onChange={(e) => setName(e.detail.value)}
                    placeholder={t(`${prefix}.namePlaceholder`)}
                  />
                </FormField>
                <FormField
                  label={t(`${prefix}.descriptionLabel`)}
                  description={t(`${prefix}.descriptionDescription`)}
                >
                  <Textarea
                    value={description}
                    onChange={(e) => setDescription(e.detail.value)}
                    placeholder={t(`${prefix}.descriptionPlaceholder`)}
                    rows={3}
                  />
                </FormField>
                <FormField
                  label={t(`${prefix}.tagsLabel`)}
                  description={t(`${prefix}.tagsDescription`)}
                >
                  <SpaceBetween size="xs">
                    <SpaceBetween size="xs" direction="horizontal">
                      <Input
                        value={tagInput}
                        onChange={(e) => setTagInput(e.detail.value)}
                        placeholder={t(`${prefix}.tagPlaceholder`)}
                        onKeyDown={(e) => {
                          if (e.detail.key === 'Enter') {
                            e.preventDefault();
                            handleAddTag();
                          }
                        }}
                      />
                      <Button
                        formAction="none"
                        onClick={handleAddTag}
                        disabled={!tagInput.trim()}
                      >
                        {t(`${prefix}.addTag`)}
                      </Button>
                    </SpaceBetween>
                    {tags.length > 0 && (
                      <TokenGroup
                        items={tags.map((tag) => ({
                          label: tag,
                          dismissLabel: t(`${prefix}.removeTag`, { tag }),
                        }))}
                        onDismiss={({ detail }) => {
                          setTags(
                            tags.filter((_, i) => i !== detail.itemIndex),
                          );
                        }}
                      />
                    )}
                  </SpaceBetween>
                </FormField>
              </SpaceBetween>
            </Container>

            <Container
              header={
                <Header
                  variant="h2"
                  actions={
                    <Button
                      formAction="none"
                      iconName={activeTabId === 'visual' ? 'edit' : 'view-full'}
                      onClick={() =>
                        setActiveTabId(
                          activeTabId === 'visual' ? 'xml' : 'visual',
                        )
                      }
                    >
                      {activeTabId === 'visual'
                        ? t(`${prefix}.xmlEditor`)
                        : t(`${prefix}.visualEditor`)}
                    </Button>
                  }
                >
                  {t(`${prefix}.bpmnDefinition`)}
                </Header>
              }
            >
              <Tabs
                activeTabId={bpmnSubTab}
                onChange={({ detail }) => setBpmnSubTab(detail.activeTabId)}
                tabs={[
                  {
                    id: 'assessment',
                    label: t('version.assessmentWorkflow'),
                    content:
                      activeTabId === 'visual'
                        ? renderBpmnEditor(
                            assessment,
                            setAssessment,
                            workflowId,
                          )
                        : renderXmlEditor(assessment, setAssessment),
                  },
                  {
                    id: 'execution',
                    label: t('version.executionWorkflowOptional'),
                    content:
                      activeTabId === 'visual'
                        ? renderBpmnEditor(
                            execution,
                            setExecution,
                            workflowId ? `${workflowId}:execution` : undefined,
                          )
                        : renderXmlEditor(execution, setExecution),
                  },
                ]}
              />
            </Container>

            <ExpandableSection
              variant="container"
              headerText={t('version.advancedSection')}
              headerDescription={t('version.advancedSectionDescription')}
              defaultExpanded={false}
            >
              <Tabs
                tabs={[
                  {
                    id: 'assessment',
                    label: t('version.assessmentWorkflow'),
                    content: renderPhaseSchemas(assessment),
                  },
                  {
                    id: 'execution',
                    label: t('version.executionWorkflowOptional'),
                    content: renderPhaseSchemas(execution),
                  },
                ]}
              />
            </ExpandableSection>

            {mode === 'edit' && (
              <Container
                header={
                  <Header variant="h2">{t('edit.versionInformation')}</Header>
                }
              >
                <SpaceBetween size="m">
                  <FormField
                    label={t('edit.versionIncrement')}
                    description={t('edit.versionIncrementDescription')}
                  >
                    <RadioGroup
                      value={change.type}
                      onChange={(e) =>
                        setChange({
                          ...change,
                          type: e.detail.value as 'patch' | 'minor' | 'major',
                        })
                      }
                      items={[
                        {
                          value: 'patch',
                          label: t('edit.patch'),
                          description: t('edit.patchDescription'),
                        },
                        {
                          value: 'minor',
                          label: t('edit.minor'),
                          description: t('edit.minorDescription'),
                        },
                        {
                          value: 'major',
                          label: t('edit.major'),
                          description: t('edit.majorDescription'),
                        },
                      ]}
                    />
                  </FormField>
                  <FormField
                    label={t('edit.changeTitle')}
                    description={t('edit.changeTitleDescription')}
                    constraintText={t('edit.changeTitleConstraint')}
                  >
                    <Input
                      value={change.title}
                      onChange={(e) =>
                        setChange({
                          ...change,
                          title: e.detail.value.slice(0, 72),
                        })
                      }
                      placeholder={t('edit.changeTitlePlaceholder')}
                    />
                  </FormField>
                  <FormField
                    label={t('edit.changeDescriptionLabel')}
                    description={t('edit.changeDescriptionDescription')}
                  >
                    <Textarea
                      value={change.description}
                      onChange={(e) =>
                        setChange({
                          ...change,
                          description: e.detail.value,
                        })
                      }
                      placeholder={t('edit.changeDescriptionPlaceholder')}
                      rows={3}
                    />
                  </FormField>
                </SpaceBetween>
              </Container>
            )}
          </SpaceBetween>
        </Form>
      </form>
    </ContentLayout>
  );
}
