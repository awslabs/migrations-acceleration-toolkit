/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import RequirePermission from '../../components/RequirePermission';
import { useMutation } from '@tanstack/react-query';

import { useBackend } from '../../hooks/useBackend';
import {
  WorkflowEditorForm,
  DEFAULT_FORM_VALUES,
  type WorkflowFormData,
} from '../../components/WorkflowEditorForm/index.js';
import { parseBpmnXml } from '../../components/XyBpmnViewer/bpmn-to-xyflow.js';

export const Route = createFileRoute('/workflows/create')({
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
  const api = useBackend();
  const nav = useNavigate();

  const createMutation = useMutation({
    ...api.workflows.create.mutationOptions(),
    onSuccess: (result) => {
      nav({
        to: '/workflows/$workflowId',
        params: { workflowId: result.workflowId },
      });
    },
  });

  const handleSubmit = async (data: WorkflowFormData) => {
    const executionResult = await parseBpmnXml(data.execution.xml);
    const hasExecution =
      executionResult.nodes.length > 1 || executionResult.edges.length > 0;
    await createMutation.mutateAsync({
      name: data.name,
      description: data.description || undefined,
      xml: data.assessment.xml || undefined,
      inputSchema: data.assessment.inputSchema,
      outputSchema: data.assessment.outputSchema,
      executionXml: hasExecution ? data.execution.xml : undefined,
      executionInputSchema: hasExecution
        ? data.execution.inputSchema
        : undefined,
      executionOutputSchema: hasExecution
        ? data.execution.outputSchema
        : undefined,
      tags: data.tags.length > 0 ? data.tags : undefined,
    });
  };

  return (
    <WorkflowEditorForm
      mode="create"
      initialValues={DEFAULT_FORM_VALUES}
      onSubmit={handleSubmit}
      isSubmitting={createMutation.isPending}
      errorText={createMutation.error?.message}
      onCancel={() => nav({ to: '/workflows' })}
    />
  );
}
