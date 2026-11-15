/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * CallActivity Tab Component
 *
 * Manages workflow selection for CallActivity elements.
 * For migration workflows (those with a paired :execution workflow),
 * shows a phase selector to choose assessment or execution.
 */

import { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type Modeler from 'bpmn-js/lib/Modeler';
import type { ModdleElement } from 'bpmn-js/lib/model/Types';
import {
  Alert,
  Box,
  Container,
  FormField,
  RadioGroup,
  Select,
  SpaceBetween,
} from '@cloudscape-design/components';
import { useQuery } from '@tanstack/react-query';
import { useBackend } from '../../hooks/useBackend';
import { getCalledElement, setCalledElement } from '../../utils/bpmn-xml-utils';

interface CallActivityTabProps {
  element: ModdleElement | null;
  modeler: Modeler;
  readonly?: boolean;
}

export function CallActivityTab({
  element,
  modeler,
  readonly = false,
}: CallActivityTabProps) {
  const [selectedWorkflow, setSelectedWorkflow] = useState<string | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null);
  const [selectedPhase, setSelectedPhase] = useState<
    'assessment' | 'execution'
  >('assessment');
  const backend = useBackend();
  const { t } = useTranslation('bpmn-properties');

  // Load called element when element changes
  useEffect(() => {
    if (!element) {
      setSelectedWorkflow(null);
      setSelectedVersion(null);
      setSelectedPhase('assessment');
      return;
    }

    const calledEl = getCalledElement(element);
    const workflowName = calledEl.workflowName || null;

    if (workflowName?.endsWith(':execution')) {
      setSelectedWorkflow(workflowName.slice(0, -':execution'.length));
      setSelectedPhase('execution');
    } else {
      setSelectedWorkflow(workflowName);
      setSelectedPhase('assessment');
    }
    setSelectedVersion(calledEl.versionId || null);
  }, [element]);

  // Fetch available workflows
  const { data: workflowsData } = useQuery({
    ...backend.workflows.list.queryOptions({}),
  });

  // Check if selected workflow is a migration workflow via its type field
  const isMigrationWorkflow = useMemo(() => {
    if (!selectedWorkflow || !workflowsData?.workflows) return false;
    const wf = workflowsData.workflows.find(
      (w) => w.workflowId === selectedWorkflow,
    );
    return (wf as any)?.type === 'migration-workflow';
  }, [selectedWorkflow, workflowsData?.workflows]);

  // Fetch versions for the effective workflow (base or :execution depending on phase)
  const effectiveWorkflowId =
    selectedPhase === 'execution' && isMigrationWorkflow
      ? `${selectedWorkflow}:execution`
      : selectedWorkflow;

  const { data: versionsData } = useQuery({
    ...backend.workflows.listVersions.queryOptions({
      workflowId: effectiveWorkflowId || '',
    }),
    enabled: !!effectiveWorkflowId,
  });

  // Handle workflow selection
  const handleWorkflowChange = (workflowId: string | null) => {
    setSelectedWorkflow(workflowId);
    setSelectedVersion(null);
    setSelectedPhase('assessment');

    if (!element || !workflowId) return;
    setCalledElement(element, modeler, '', '');
  };

  // Handle phase selection
  const handlePhaseChange = (phase: 'assessment' | 'execution') => {
    setSelectedPhase(phase);
    setSelectedVersion(null);

    if (!element || !selectedWorkflow) return;
    setCalledElement(element, modeler, '', '');
  };

  // Handle version selection
  const handleVersionChange = (version: string | null) => {
    setSelectedVersion(version);

    if (!element || !selectedWorkflow || !version) return;

    const workflowIdForCalledElement =
      selectedPhase === 'execution' && isMigrationWorkflow
        ? `${selectedWorkflow}:execution`
        : selectedWorkflow;

    setCalledElement(element, modeler, workflowIdForCalledElement, version);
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
        <Alert type="info">{t('callActivity.infoAlert')}</Alert>

        <FormField
          label={t('callActivity.workflow')}
          description={t('callActivity.workflowDescription')}
          stretch
        >
          <Select
            selectedOption={
              selectedWorkflow
                ? {
                    label:
                      workflowsData?.workflows.find(
                        (w) => w.workflowId === selectedWorkflow,
                      )?.name || selectedWorkflow,
                    value: selectedWorkflow,
                  }
                : null
            }
            onChange={({ detail }) =>
              handleWorkflowChange(detail.selectedOption.value || null)
            }
            options={
              workflowsData?.workflows.map((workflow) => ({
                label: workflow.name,
                value: workflow.workflowId,
                description: workflow.description,
              })) || []
            }
            placeholder={t('callActivity.workflowPlaceholder')}
            disabled={readonly}
            loadingText={t('callActivity.loadingWorkflows')}
            statusType={workflowsData ? 'finished' : 'loading'}
          />
        </FormField>

        {selectedWorkflow && isMigrationWorkflow && (
          <FormField
            label={t('callActivity.phase')}
            description={t('callActivity.phaseDescription')}
            stretch
          >
            <SpaceBetween size="xs">
              <Alert type="info">
                {t('callActivity.migrationWorkflowInfo')}
              </Alert>
              <RadioGroup
                value={selectedPhase}
                onChange={({ detail }) =>
                  handlePhaseChange(detail.value as 'assessment' | 'execution')
                }
                items={[
                  {
                    value: 'assessment',
                    label: t('callActivity.assessment'),
                    description: t('callActivity.assessmentDescription'),
                  },
                  {
                    value: 'execution',
                    label: t('callActivity.execution'),
                    description: t('callActivity.executionDescription'),
                  },
                ]}
                readOnly={readonly}
              />
            </SpaceBetween>
          </FormField>
        )}

        {selectedWorkflow && (
          <FormField
            label={t('callActivity.version')}
            description={t('callActivity.versionDescription')}
            stretch
          >
            <Select
              selectedOption={
                selectedVersion
                  ? {
                      label:
                        versionsData?.versions.find(
                          (v) => v.version === selectedVersion,
                        )?.version || selectedVersion,
                      value: selectedVersion,
                    }
                  : null
              }
              onChange={({ detail }) =>
                handleVersionChange(detail.selectedOption.value || null)
              }
              options={
                versionsData?.versions.map((version) => ({
                  label: `v${version.version}${version.isLatest ? ` (${t('callActivity.latest')})` : ''}`,
                  value: version.version,
                  description: version.changeTitle || version.description,
                })) || []
              }
              placeholder={t('callActivity.versionPlaceholder')}
              disabled={readonly}
              loadingText={t('callActivity.loadingVersions')}
              statusType={versionsData ? 'finished' : 'loading'}
            />
          </FormField>
        )}

        {selectedWorkflow && selectedVersion && (
          <Alert type="success">
            <SpaceBetween size="xs">
              <Box variant="strong">{t('callActivity.selectedTitle')}</Box>
              <Box>{t('callActivity.selectedDescription')}</Box>
              <Box fontSize="body-s" color="text-body-secondary">
                {t('callActivity.selectedHint')}
              </Box>
            </SpaceBetween>
          </Alert>
        )}
      </SpaceBetween>
    </Container>
  );
}
