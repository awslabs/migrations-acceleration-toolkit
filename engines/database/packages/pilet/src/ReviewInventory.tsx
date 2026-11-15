/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useCallback, useMemo, useState } from 'react';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useMutation,
} from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import Spinner from '@cloudscape-design/components/spinner';
import Alert from '@cloudscape-design/components/alert';
import Button from '@cloudscape-design/components/button';
import Box from '@cloudscape-design/components/box';
import SpaceBetween from '@cloudscape-design/components/space-between';
import FormField from '@cloudscape-design/components/form-field';
import Textarea from '@cloudscape-design/components/textarea';
import StatusIndicator from '@cloudscape-design/components/status-indicator';

import InventoryTable from './InventoryTable';
import {
  detectSourceEngine,
  getInputColumnsForEngine,
} from './inventory-fields';
import {
  EngineDatabaseApiContext,
  useEngineDatabaseApi,
  createEngineDatabaseApiClient,
} from './api-client';

// ─── Main Review Inventory Content ───────────────────────────────────────────

const ReviewInventoryContent: React.FC<{
  token: string;
  migrationId: string;
  engineUrl: string;
  navigate: (path: string) => void;
}> = ({ token, migrationId }) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const [message, setMessage] = useState('');
  const [flashItems, setFlashItems] = useState<any[]>([]);

  // Load task state
  const taskStateQuery = useQuery(
    api.reviewInventory.getState.queryOptions({ token }),
  );

  // Load inventory data for review
  const inventoryQuery = useQuery({
    ...api.reviewInventory.getInventory.queryOptions({ token }),
    enabled: !!taskStateQuery.data,
    retry: false,
  });

  // Load revision history scoped to this task's sub-workflow so sibling
  // sub-workflows (e.g. another DB's inventory) don't appear as prior edits.
  const activityId = taskStateQuery.data?.activityId;
  const revisionHistoryQuery = useQuery({
    ...api.discovery.getRevisionHistory.queryOptions({
      migrationId,
      activityId,
    }),
    enabled: !!taskStateQuery.data,
  });

  // Submit review mutation
  const approveMutation = useMutation(
    api.reviewInventory.submit.mutationOptions({
      onSuccess: () => {
        taskStateQuery.refetch();
        setFlashItems([
          {
            type: 'success',
            content: t('reviewInventory.approveSuccess'),
            dismissible: true,
            onDismiss: () => setFlashItems([]),
            id: 'approve-success',
          },
        ]);
      },
      onError: (error: any) => {
        setFlashItems([
          {
            type: 'error',
            content: t('reviewInventory.approveFailed', {
              message: error.message,
            }),
            dismissible: true,
            onDismiss: () => setFlashItems([]),
            id: 'approve-error',
          },
        ]);
      },
    }),
  );

  const rejectMutation = useMutation(
    api.reviewInventory.submit.mutationOptions({
      onSuccess: () => {
        taskStateQuery.refetch();
        setFlashItems([
          {
            type: 'warning',
            content: t('reviewInventory.rejectSuccess'),
            dismissible: true,
            onDismiss: () => setFlashItems([]),
            id: 'reject-success',
          },
        ]);
      },
      onError: (error: any) => {
        setFlashItems([
          {
            type: 'error',
            content: t('reviewInventory.rejectFailed', {
              message: error.message,
            }),
            dismissible: true,
            onDismiss: () => setFlashItems([]),
            id: 'reject-error',
          },
        ]);
      },
    }),
  );

  const handleApprove = useCallback(() => {
    approveMutation.mutate({
      token,
      approved: true,
      message: message || t('reviewInventory.defaultApproveMessage'),
    });
  }, [token, message, approveMutation]);

  const handleReject = useCallback(() => {
    if (!message.trim()) {
      setFlashItems([
        {
          type: 'warning',
          content: t('reviewInventory.rejectValidation'),
          dismissible: true,
          onDismiss: () => setFlashItems([]),
          id: 'reject-validation',
        },
      ]);
      return;
    }
    setFlashItems([]);
    rejectMutation.mutate({
      token,
      approved: false,
      message,
    });
  }, [token, message, rejectMutation]);

  // Loading state
  if (taskStateQuery.isLoading) {
    return <Spinner size="large" />;
  }

  if (taskStateQuery.error) {
    return (
      <Alert type="error" header={t('common.errorLoadingTask')}>
        {taskStateQuery.error.message}
      </Alert>
    );
  }

  const taskState = taskStateQuery.data;
  if (!taskState) {
    return (
      <Alert type="warning" header={t('common.noTaskFound')}>
        {t('reviewInventory.noTaskMessage')}
      </Alert>
    );
  }

  const records = inventoryQuery.data?.records ?? [];
  const sourceEngine = detectSourceEngine(records);
  const visibleColumns = getInputColumnsForEngine(sourceEngine);

  // Already decided
  if (taskState.status !== 'pending') {
    return (
      <SpaceBetween size="m">
        <StatusIndicator
          type={taskState.status === 'approved' ? 'success' : 'error'}
        >
          {taskState.status === 'approved'
            ? t('reviewInventory.inventoryApproved')
            : t('reviewInventory.inventoryRejected')}
        </StatusIndicator>
        {taskState.message && (
          <Box color="text-body-secondary" fontSize="body-s">
            {taskState.message}
          </Box>
        )}
        {taskState.decidedAt && (
          <Box color="text-body-secondary" fontSize="body-s">
            {t('reviewInventory.decidedAt', {
              date: new Date(taskState.decidedAt).toLocaleString(),
            })}
          </Box>
        )}

        {/* Still show the inventory table in read-only mode */}
        <InventoryTable
          title={t('discovery.databaseInventoryReadOnly')}
          description={`Migration: ${migrationId} · Revision: ${taskState.inventoryRevisionId.slice(0, 8)}...`}
          records={records}
          loading={inventoryQuery.isLoading}
          visibleColumns={visibleColumns}
          revisionHistory={revisionHistoryQuery.data}
        />
      </SpaceBetween>
    );
  }

  const isSubmitting = approveMutation.isPending || rejectMutation.isPending;

  return (
    <SpaceBetween size="m">
      {flashItems.length > 0 &&
        flashItems.map((item) => (
          <Alert
            key={item.id}
            type={item.type}
            dismissible={item.dismissible}
            onDismiss={item.onDismiss}
          >
            {item.content}
          </Alert>
        ))}

      <InventoryTable
        title={t('reviewInventory.reviewDatabaseInventory')}
        description={`Migration: ${migrationId} · Revision: ${taskState.inventoryRevisionId.slice(0, 8)}...`}
        records={records}
        loading={inventoryQuery.isLoading}
        visibleColumns={visibleColumns}
        revisionHistory={revisionHistoryQuery.data}
        headerActions={
          <SpaceBetween direction="horizontal" size="xs">
            <Button
              variant="primary"
              onClick={handleApprove}
              loading={approveMutation.isPending}
              disabled={isSubmitting}
            >
              {t('common.approve')}
            </Button>
            <Button
              onClick={handleReject}
              loading={rejectMutation.isPending}
              disabled={isSubmitting}
            >
              {t('common.reject')}
            </Button>
          </SpaceBetween>
        }
      />

      <FormField
        label={t('reviewInventory.reviewMessage')}
        description={t('reviewInventory.reviewMessageDescription')}
      >
        <Textarea
          value={message}
          onChange={({ detail }) => setMessage(detail.value)}
          placeholder={t('reviewInventory.reviewMessagePlaceholder')}
          disabled={isSubmitting}
          rows={3}
        />
      </FormField>
    </SpaceBetween>
  );
};

// ─── Wrapper with providers ──────────────────────────────────────────────────

interface ReviewInventoryExtensionParams {
  token: string;
  engineUrl: string;
  migrationId: string;
  navigate: (path: string) => void;
}

const ReviewInventory: React.FC<{
  params: ReviewInventoryExtensionParams;
}> = ({ params }) => {
  const { token, engineUrl, migrationId, navigate } = params;

  const queryClient = useMemo(() => new QueryClient(), []);
  const trpcClient = useMemo(
    () => createEngineDatabaseApiClient(engineUrl),
    [engineUrl],
  );

  return (
    <QueryClientProvider client={queryClient}>
      <EngineDatabaseApiContext.TRPCProvider
        trpcClient={trpcClient}
        queryClient={queryClient}
      >
        <ReviewInventoryContent
          token={token}
          migrationId={migrationId}
          engineUrl={engineUrl}
          navigate={navigate}
        />
      </EngineDatabaseApiContext.TRPCProvider>
    </QueryClientProvider>
  );
};

export default ReviewInventory;
