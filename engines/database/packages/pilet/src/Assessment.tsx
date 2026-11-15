/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useMemo, useState, useEffect, useRef } from 'react';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import SpaceBetween from '@cloudscape-design/components/space-between';
import ProgressBar from '@cloudscape-design/components/progress-bar';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';
import Header from '@cloudscape-design/components/header';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Badge from '@cloudscape-design/components/badge';
import Popover from '@cloudscape-design/components/popover';

import AssessmentStatusIndicator from './AssessmentStatusIndicator';
import {
  FIELDS,
  ASSESSMENT_STATUS_COLUMNS,
  ASSESSMENT_OUTPUT_COLUMNS,
  INVENTORY_INPUT_COLUMNS,
  METADATA_COLUMNS,
  ALL_ASSESSMENT_COLUMNS,
  type InventoryRecord,
} from './inventory-fields';
import ViewInventoryModal from './ViewInventoryModal';
import {
  FieldHistoryPanel,
  wrapCellWithHistory,
  useFieldHistorySelection,
  type OnFieldClickFn,
} from './FieldHistoryPanel';
import {
  EngineDatabaseApiContext,
  useEngineDatabaseApi,
  createEngineDatabaseApiClient,
} from './api-client';

// ─── Helper: build column definitions ────────────────────────────────────────

function buildColumnDefs(
  columns: (keyof InventoryRecord)[],
  t: (key: string, options?: Record<string, unknown>) => string,
  records?: InventoryRecord[],
  revisionHistory?: import('@mat/engine-database-api').IRevisionHistory,
  onFieldClick?: OnFieldClickFn,
) {
  return columns.map((key) => {
    const field = FIELDS.find((f) => f.key === key)!;
    if (key === 'assessmentStatus') {
      return {
        id: key as string,
        header: t(field.labelKey),
        cell: (item: InventoryRecord) => {
          const status = item.assessmentStatus;
          if (!status) return '-';
          return (
            <span data-testid={`cell-assessmentStatus-${item.dbIdentifier}`}>
              <AssessmentStatusIndicator status={status} />
            </span>
          );
        },
      };
    }
    if (key === 'assessmentErrorCode') {
      return {
        id: key as string,
        header: t(field.labelKey),
        cell: (item: InventoryRecord) => {
          const code = item.assessmentErrorCode;
          const message = item.assessmentStatusReason;
          if (!code) return '-';
          const badge = <Badge color="red">{code.replace(/_/g, ' ')}</Badge>;
          if (!message) return badge;
          return (
            <Popover
              dismissButton={false}
              position="top"
              size="medium"
              triggerType="custom"
              content={message}
            >
              {badge}
            </Popover>
          );
        },
      };
    }
    if (key === 'assessmentEventTrail') {
      return {
        id: key as string,
        header: t(field.labelKey),
        cell: (item: InventoryRecord) => {
          const trail = item.assessmentEventTrail;
          if (!trail || trail.length === 0) return '-';

          const content = (
            <div
              style={{ maxHeight: '400px', overflowY: 'auto', padding: '8px' }}
            >
              {trail.map((event, idx) => (
                <div key={idx} style={{ marginBottom: '4px' }}>
                  {event}
                </div>
              ))}
            </div>
          );

          return (
            <Popover
              dismissButton={false}
              position="top"
              size="large"
              triggerType="text"
              content={content}
            >
              {t('assessment.assessmentEventTrail')}
            </Popover>
          );
        },
      };
    }
    return {
      id: key as string,
      header: t(field.labelKey),
      cell: (item: InventoryRecord) => {
        const idx = records ? records.indexOf(item) : -1;
        const val = item[key];
        let content: React.ReactNode;
        if (val === undefined || val === null) {
          content = '-';
        } else if (key === 'recPricingYearlyUSD' && typeof val === 'number') {
          content =
            '$' +
            val.toLocaleString('en-US', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            });
        } else if (
          (key === 'recPricingRi1yrFullUpfrontYearlyUSD' ||
            key === 'recPricingRi3yrFullUpfrontYearlyUSD' ||
            key === 'recPricingRi3yrPartialUpfrontYearlyUSD' ||
            key === 'recPricingRi3yrPartialUpfrontRecurringYearlyUSD' ||
            key === 'recPricingSavingsPlan1yrYearlyUSD' ||
            key === 'recStorageYearlyUSD') &&
          typeof val === 'number'
        ) {
          content =
            '$' +
            val.toLocaleString('en-US', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            });
        } else {
          content = String(val);
        }
        return wrapCellWithHistory(
          content,
          key as string,
          idx,
          revisionHistory,
          onFieldClick,
          item.dbIdentifier,
        );
      },
    };
  });
}

// ─── Assessment Content ──────────────────────────────────────────────────────

interface AssessmentProgressState {
  status: 'pending' | 'running' | 'completed' | 'failed';
  progress: number;
  totalRecords?: number;
  successCount?: number;
  failureCountTotal?: number;
  inventoryRevisionId?: string;
}

const AssessmentContent: React.FC<{
  token: string;
  engineUrl: string;
  migrationId: string;
  navigate: (path: string) => void;
}> = ({ token, engineUrl, migrationId }) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const [progressState, setProgressState] = useState<AssessmentProgressState>({
    status: 'pending',
    progress: 0,
  });
  const [viewingIndex, setViewingIndex] = useState<number | null>(null);
  const { historySelection, handleFieldClick, dismissHistory } =
    useFieldHistorySelection();

  // Use the tRPC client directly for the assessment progress subscription
  const trpcClientRef = useRef(
    useMemo(() => createEngineDatabaseApiClient(engineUrl), [engineUrl]),
  );

  useEffect(() => {
    const subscription = trpcClientRef.current.assessment.progress.subscribe(
      { token },
      {
        onData: (data) => {
          setProgressState(data as AssessmentProgressState);
        },
        onError: (err) => {
          console.error('[Assessment] Subscription error:', err);
        },
        onComplete: () => {
          console.log('[Assessment] Subscription completed');
        },
      },
    );

    return () => {
      subscription.unsubscribe();
    };
  }, [token]);

  const isCompleted = progressState.status === 'completed';
  const isFailed = progressState.status === 'failed';
  const isRunning =
    progressState.status === 'running' || progressState.status === 'pending';

  // Load task state so we know which sub-workflow this assessment belongs to.
  const taskStateQuery = useQuery({
    ...api.assessment.getState.queryOptions({ token }),
    enabled: isCompleted,
    retry: false,
  });
  const activityId = taskStateQuery.data?.activityId;

  // Fetch inventory records when assessment is complete, scoped to this
  // task's sub-workflow so sibling sub-workflows don't show up.
  const inventoryQuery = useQuery({
    ...api.migration.getLatestInventory.queryOptions({
      migrationId,
      activityId,
    }),
    enabled: isCompleted && !!taskStateQuery.data,
    retry: false,
  });

  // Load revision history scoped to this task's sub-workflow.
  const revisionHistoryQuery = useQuery({
    ...api.discovery.getRevisionHistory.queryOptions({
      migrationId,
      activityId,
    }),
    enabled: isCompleted && !!taskStateQuery.data,
  });

  const records = (inventoryQuery.data?.records ?? []) as InventoryRecord[];

  const onFieldClick = revisionHistoryQuery.data ? handleFieldClick : undefined;

  return (
    <SpaceBetween size="l">
      {isRunning && (
        <ProgressBar
          status="in-progress"
          value={progressState.progress}
          label={t('assessment.progressLabel')}
          description={t('assessment.progressDescription')}
          additionalInfo={t('assessment.progressInfo', {
            progress: progressState.progress,
          })}
        />
      )}

      {isCompleted && (
        <StatusIndicator type="success">
          {t('assessment.completeMessage', {
            successCount: progressState.successCount ?? 0,
            failureCount: progressState.failureCountTotal ?? 0,
          })}
        </StatusIndicator>
      )}

      {isFailed && (
        <StatusIndicator type="error">{t('assessment.failed')}</StatusIndicator>
      )}

      {/* Assessment Results Table — shown when assessment is complete */}
      {isCompleted && (
        <Table
          header={
            <Header
              variant="h2"
              description={t('assessment.resultsDescription')}
              counter={records.length > 0 ? `(${records.length})` : undefined}
            >
              {t('assessment.resultsHeader')}
            </Header>
          }
          loading={inventoryQuery.isLoading}
          loadingText={t('assessment.loadingResults')}
          columnDefinitions={[
            // View button column
            {
              id: 'view-record',
              header: t('common.view'),
              cell: (item: InventoryRecord) => {
                const idx = records.findIndex(
                  (r) => r.dbIdentifier === item.dbIdentifier,
                );
                return (
                  <Button
                    iconName="status-info"
                    variant="icon"
                    onClick={() => setViewingIndex(idx)}
                    ariaLabel={t('common.viewRecordAriaLabel')}
                  />
                );
              },
            },
            // Database identifier
            {
              id: 'dbIdentifier',
              header: t('common.database'),
              cell: (item: InventoryRecord) => {
                const content = item.dbIdentifier || '-';
                return item.included === false ? (
                  <span style={{ opacity: 0.45 }}>{content}</span>
                ) : (
                  content
                );
              },
            },
            // Assessment status columns
            ...buildColumnDefs(ASSESSMENT_STATUS_COLUMNS, t),
            // Recommendation / assessment output columns
            ...buildColumnDefs(
              ASSESSMENT_OUTPUT_COLUMNS,
              t,
              records,
              revisionHistoryQuery.data,
              onFieldClick,
            ),
          ]}
          items={records}
          empty={
            <Box textAlign="center" color="inherit" padding="l">
              <b>{t('assessment.noResults')}</b>
            </Box>
          }
        />
      )}

      {/* Read-only view modal for assessment results */}
      <ViewInventoryModal
        visible={viewingIndex !== null}
        record={viewingIndex !== null ? records[viewingIndex] : null}
        displayFields={[
          ...INVENTORY_INPUT_COLUMNS,
          ...METADATA_COLUMNS,
          ...ALL_ASSESSMENT_COLUMNS,
        ]}
        header={t('assessment.viewRecordDetails')}
        onDismiss={() => setViewingIndex(null)}
        revisionHistory={revisionHistoryQuery.data}
        recordIndex={viewingIndex ?? undefined}
      />
      {revisionHistoryQuery.data && (
        <FieldHistoryPanel
          selection={historySelection}
          revisionHistory={revisionHistoryQuery.data}
          onDismiss={dismissHistory}
        />
      )}
    </SpaceBetween>
  );
};

// ─── Wrapper with providers ──────────────────────────────────────────────────

interface AssessmentExtensionParams {
  token: string;
  engineUrl: string;
  migrationId: string;
  navigate: (path: string) => void;
}

const Assessment: React.FC<{ params: AssessmentExtensionParams }> = ({
  params,
}) => {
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
        <AssessmentContent
          token={token}
          engineUrl={engineUrl}
          migrationId={migrationId}
          navigate={navigate}
        />
      </EngineDatabaseApiContext.TRPCProvider>
    </QueryClientProvider>
  );
};

export default Assessment;
