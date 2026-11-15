/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Box,
  Button,
  Container,
  ContentLayout,
  Header,
  SpaceBetween,
  Spinner,
} from '@cloudscape-design/components';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import RequirePermission from '../../../components/RequirePermission';
import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { useBackend } from '../../../hooks/useBackend';
import {
  WorkflowEditorForm,
  DEFAULT_FORM_VALUES,
  type WorkflowFormData,
} from '../../../components/WorkflowEditorForm/index.js';
import { parseBpmnXml } from '../../../components/XyBpmnViewer/bpmn-to-xyflow.js';
import { safeFormatXml } from '../../../utils/bpmn-xml-utils';

export const Route = createFileRoute('/workflows/$workflowId/edit')({
  component: GuardedRouteComponent,
});

/** R12: administrative page — gated on the permission its content needs. */
function GuardedRouteComponent() {
  return (
    <RequirePermission permission="platform:workflow.view">
      <RouteComponent />
    </RequirePermission>
  );
}

function RouteComponent() {
  const { workflowId } = Route.useParams();
  const nav = useNavigate();
  const api = useBackend();
  const queryClient = useQueryClient();
  const { t } = useTranslation('workflows');

  const { data, isLoading, error } = useQuery({
    ...api.workflows.get.queryOptions({ workflowId }),
  });

  // Try to fetch the execution workflow
  const executionWorkflowId = `${workflowId}:execution`;
  const { data: executionData, isPending: isExecutionPending } = useQuery({
    ...api.workflows.get.queryOptions({ workflowId: executionWorkflowId }),
    retry: false,
  });

  const updateMutation = useMutation({
    ...api.workflows.update.mutationOptions(),
  });

  const deleteMutation = useMutation({
    ...api.workflows.delete.mutationOptions(),
  });

  const initialValues: WorkflowFormData = useMemo(() => {
    if (!data?.version) return DEFAULT_FORM_VALUES;
    return {
      name: data.version.name,
      description: data.version.description || '',
      assessment: {
        xml: safeFormatXml(data.version.xml),
        inputSchema: data.version.inputSchema,
        outputSchema: data.version.outputSchema,
      },
      execution: {
        xml: executionData?.version
          ? safeFormatXml(executionData.version.xml)
          : DEFAULT_FORM_VALUES.execution.xml,
        inputSchema: executionData?.version?.inputSchema,
        outputSchema: executionData?.version?.outputSchema,
      },
      tags: data.version.tags || [],
      change: { type: 'patch', title: '', description: '' },
    };
  }, [data?.version, executionData?.version]);

  const handleSubmit = async (formData: WorkflowFormData) => {
    // Update assessment workflow
    await updateMutation.mutateAsync({
      workflowId,
      changeType: formData.change.type,
      name: formData.name,
      description: formData.description || undefined,
      xml: formData.assessment.xml || undefined,
      inputSchema: formData.assessment.inputSchema,
      outputSchema: formData.assessment.outputSchema,
      tags: formData.tags.length > 0 ? formData.tags : undefined,
      changeTitle: formData.change.title || undefined,
      changeDescription: formData.change.description || undefined,
    });

    // Handle execution workflow
    const executionResult = await parseBpmnXml(formData.execution.xml);
    const hasExecution =
      executionResult.nodes.length > 1 || executionResult.edges.length > 0;
    if (hasExecution) {
      // Has content → update or create
      await updateMutation.mutateAsync({
        workflowId: executionWorkflowId,
        changeType: formData.change.type,
        xml: formData.execution.xml || undefined,
        inputSchema: formData.execution.inputSchema,
        outputSchema: formData.execution.outputSchema,
        changeTitle: formData.change.title || undefined,
        changeDescription: formData.change.description || undefined,
      });
    } else if (executionData?.version) {
      // Cleared but previously existed → delete
      await deleteMutation.mutateAsync({ workflowId: executionWorkflowId });
      // Remove cached data so the view page doesn't show stale execution workflow
      queryClient.removeQueries({
        queryKey: api.workflows.get.queryOptions({
          workflowId: executionWorkflowId,
        }).queryKey,
      });
    }

    nav({
      to: '/workflows/$workflowId/versions/$version',
      params: { workflowId, version: 'latest' },
    });
  };

  if (isLoading || isExecutionPending) {
    return (
      <Box textAlign="center" padding="xxl">
        <Spinner size="large" />
      </Box>
    );
  }

  if (error || !data) {
    return (
      <ContentLayout
        header={<Header variant="h1">{t('edit.notFoundTitle')}</Header>}
      >
        <Container>
          <Box textAlign="center" padding="xxl">
            <SpaceBetween size="m">
              <Box variant="p">
                {error?.message || t('edit.notFoundMessage')}
              </Box>
              <Button onClick={() => nav({ to: '/workflows' })}>
                {t('edit.backToWorkflows')}
              </Button>
            </SpaceBetween>
          </Box>
        </Container>
      </ContentLayout>
    );
  }

  return (
    <WorkflowEditorForm
      mode="edit"
      initialValues={initialValues}
      workflowId={workflowId}
      currentVersion={data.workflow.latestVersion}
      onSubmit={handleSubmit}
      isSubmitting={updateMutation.isPending}
      errorText={updateMutation.error?.message}
      onCancel={() =>
        nav({
          to: '/workflows/$workflowId/versions/$version',
          params: { workflowId, version: 'latest' },
        })
      }
    />
  );
}
