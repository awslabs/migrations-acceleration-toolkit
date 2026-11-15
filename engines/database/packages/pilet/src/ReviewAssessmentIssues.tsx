/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useMutation,
} from '@tanstack/react-query';
import Spinner from '@cloudscape-design/components/spinner';
import Alert from '@cloudscape-design/components/alert';
import Button from '@cloudscape-design/components/button';
import Box from '@cloudscape-design/components/box';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Header from '@cloudscape-design/components/header';
import Table from '@cloudscape-design/components/table';
import Badge from '@cloudscape-design/components/badge';
import Popover from '@cloudscape-design/components/popover';
import Modal from '@cloudscape-design/components/modal';

import {
  FIELDS,
  INVENTORY_INPUT_COLUMNS,
  ASSESSMENT_STATUS_COLUMNS,
  ASSESSMENT_OUTPUT_COLUMNS,
  RECOMMENDATION_OVERRIDE_COLUMNS,
  METADATA_COLUMNS,
  ALL_ASSESSMENT_COLUMNS,
  detectSourceEngine,
  getFieldsForEngine,
  getInputColumnsForEngine,
  type FieldDef,
  type InventoryRecord,
} from './inventory-fields';

import type { IRevisionHistory } from '@mat/engine-database-api';
import AssessmentStatusIndicator from './AssessmentStatusIndicator';
import { findIncompleteIncluded } from './assessment-status';
import { hasManualEditForAnyField } from './revision-history-utils';
import EditInventoryModal from './EditInventoryModal';
import ViewInventoryModal from './ViewInventoryModal';
import {
  buildIncludedColumnDef,
  excludedCellStyle,
  excludedRowStyle,
  resolveRowAction,
} from './included-toggle';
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
  revisionHistory?: IRevisionHistory,
  onFieldClick?: OnFieldClickFn,
  activeFields: FieldDef[] = FIELDS,
) {
  return columns.map((key) => {
    const field = activeFields.find((f) => f.key === key)!;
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
              data-testid={`trail-content-${item.dbIdentifier}`}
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
              data-testid={`trail-trigger-${item.dbIdentifier}`}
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
        return (
          <span data-testid={`cell-${key as string}-${item.dbIdentifier}`}>
            {wrapCellWithHistory(
              content,
              key as string,
              idx,
              revisionHistory,
              onFieldClick,
              item.dbIdentifier,
            )}
          </span>
        );
      },
    };
  });
}

// ─── Shared column definitions for assessment results ─────────────────────────

/**
 * Look up the global record index used in revision history for a given
 * dbIdentifier. The revision history stores recordIndex per entry, so we
 * scan all entries to find the first matching recordIndex.
 */
function findGlobalRecordIndex(
  revisionHistory: IRevisionHistory | undefined,
  dbIdentifier: string | undefined,
): number | undefined {
  if (!revisionHistory || !dbIdentifier) return undefined;
  for (const entry of revisionHistory.entries) {
    for (const rc of entry.recordChanges) {
      if (rc.dbIdentifier === dbIdentifier) {
        return rc.recordIndex;
      }
    }
  }
  return undefined;
}

function buildAssessmentColumnDefs(options: {
  editable: boolean;
  onEdit?: (idx: number) => void;
  onToggleIncluded?: (idx: number, included: boolean) => void;
  records?: InventoryRecord[];
  /** A record write is in flight — see `IncludedColumnOptions.pending`. */
  pending?: boolean;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  const { editable, onEdit, onToggleIncluded, records, pending, t } = options;
  return [
    // Include/exclude switch — shared with "Review recommended migration".
    buildIncludedColumnDef({ editable, onToggleIncluded, records, pending, t }),
    // Edit pencil for inventory details (only when editable)
    ...(editable && onEdit && records
      ? [
          {
            id: 'edit-inventory',
            header: t('common.edit'),
            cell: (item: InventoryRecord) => {
              const { recordIndex, disabled } = resolveRowAction(
                records,
                item,
                { pending },
              );
              return (
                <Button
                  iconName="edit"
                  variant="icon"
                  disabled={disabled}
                  onClick={() => onEdit(recordIndex)}
                  ariaLabel={t('reviewAssessmentIssues.editInventoryRecord')}
                  data-testid={`btn-edit-record-${item.dbIdentifier}`}
                />
              );
            },
          },
        ]
      : []),
    // Database identifier
    {
      id: 'dbIdentifier',
      header: t('common.database'),
      cell: (item: InventoryRecord) => {
        const content = item.dbIdentifier || '-';
        return (
          <span
            data-testid={`cell-dbIdentifier-${item.dbIdentifier}`}
            style={excludedCellStyle(item)}
          >
            {content}
          </span>
        );
      },
    },
    // Assessment status
    ...buildColumnDefs(['assessmentStatus'], t),
    // Assessment status reason (plain text)
    {
      id: 'assessmentStatusReason',
      header: t('reviewAssessmentIssues.assessmentStatusReason'),
      cell: (item: InventoryRecord) => {
        const content = item.assessmentStatusReason || '-';
        return (
          <span
            data-testid={`cell-assessmentStatusReason-${item.dbIdentifier}`}
            style={excludedCellStyle(item)}
          >
            {content}
          </span>
        );
      },
    },
    // Assessment event trail (list with popover)
    {
      id: 'assessmentEventTrail',
      header: t('assessment.assessmentEventTrail'),
      cell: (item: InventoryRecord) => {
        const trail = item.assessmentEventTrail;
        if (!trail || trail.length === 0) return '-';

        const content = (
          <div
            style={{ maxHeight: '400px', overflowY: 'auto', padding: '8px' }}
            data-testid={`trail-content-${item.dbIdentifier}`}
          >
            {trail.map((event, idx) => (
              <div key={idx} style={{ marginBottom: '4px' }}>
                {event}
              </div>
            ))}
          </div>
        );

        const trigger =
          item.included === false ? (
            <span style={excludedRowStyle}>
              {t('assessment.assessmentEventTrail')}
            </span>
          ) : (
            t('assessment.assessmentEventTrail')
          );

        return (
          <Popover
            dismissButton={false}
            position="top"
            size="large"
            triggerType="text"
            content={content}
            data-testid={`trail-trigger-${item.dbIdentifier}`}
          >
            {trigger}
          </Popover>
        );
      },
    },
  ];
}

// ─── Main Review Assessment Issues Content ───────────────────────────────────

const ReviewAssessmentIssuesContent: React.FC<{
  token: string;
  migrationId: string;
  engineUrl: string;
  navigate: (path: string) => void;
}> = ({ token, migrationId }) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editSaveError, setEditSaveError] = useState<string | null>(null);
  const [viewingOtherIndex, setViewingOtherIndex] = useState<number | null>(
    null,
  );
  const [confirmReassessVisible, setConfirmReassessVisible] = useState(false);
  const [excluding, setExcluding] = useState(false);
  const { historySelection, handleFieldClick, dismissHistory } =
    useFieldHistorySelection();

  // Load task state
  const taskStateQuery = useQuery(
    api.reviewAssessmentIssues.getState.queryOptions({ token }),
  );

  // Load inventory data (only when task has data)
  const inventoryQuery = useQuery({
    ...api.reviewAssessmentIssues.getInventory.queryOptions({ token }),
    enabled: !!taskStateQuery.data?.currentRevisionId,
    retry: false,
  });

  // Load revision history scoped to this task's sub-workflow so sibling
  // sub-workflows don't appear as prior edits.
  const activityId = taskStateQuery.data?.activityId;
  const revisionHistoryQuery = useQuery({
    ...api.discovery.getRevisionHistory.queryOptions({
      migrationId,
      activityId,
    }),
    enabled: !!taskStateQuery.data,
  });

  // Update record mutation
  const updateMutation = useMutation(
    api.reviewAssessmentIssues.updateRecord.mutationOptions({
      onSuccess: () => {
        setEditingIndex(null);
        inventoryQuery.refetch();
        taskStateQuery.refetch();
        revisionHistoryQuery.refetch();
      },
      onError: (error: any) => {
        console.error('Update failed:', error.message);
        setEditSaveError(error.message);
      },
    }),
  );

  // Submit mutation
  const submitMutation = useMutation(
    api.reviewAssessmentIssues.submit.mutationOptions({
      onSuccess: () => {
        taskStateQuery.refetch();
      },
      onError: (error: any) => {
        console.error('Submit failed:', error.message);
      },
    }),
  );

  const handleEditSave = useCallback(
    (record: InventoryRecord, comment: string) => {
      if (editingIndex === null) return;
      setEditSaveError(null);
      updateMutation.mutate({
        token,
        recordIndex: editingIndex,
        record: record as any,
        comment,
      });
    },
    [editingIndex, token, updateMutation],
  );

  const handleSubmit = useCallback(() => {
    submitMutation.mutate({ token });
  }, [token, submitMutation]);

  /**
   * Turn `included` off for every record still showing an incomplete
   * assessment. Rows the user has corrected (now "pending assessment") and rows
   * already switched to "not included" are left alone — see
   * {@link findIncompleteIncluded}.
   *
   * Sequential on purpose: updateRecord rebases each edit onto the latest
   * revision and writes a new one, so firing these in parallel would race and
   * drop all but one exclusion.
   */
  const excludeIncomplete = useCallback(async () => {
    const records = (inventoryQuery.data?.itemsToResolve ??
      []) as InventoryRecord[];
    const targets = findIncompleteIncluded(records);
    if (targets.length === 0) return;
    setExcluding(true);
    try {
      for (const { record, recordIndex } of targets) {
        await updateMutation.mutateAsync({
          token,
          recordIndex,
          record: { ...record, included: false } as any,
          comment: 'Excluded incomplete assessment from migration',
        });
      }
    } finally {
      setExcluding(false);
    }
  }, [inventoryQuery.data, token, updateMutation]);

  /**
   * Re-assessing with incomplete databases still included is almost never what
   * the user wants, so confirm first rather than submitting straight away.
   *
   * A row the user has fixed is "pending assessment" rather than incomplete, so
   * once every issue has been addressed (or explicitly de-included) the
   * re-assessment just runs.
   */
  const handleReassessClick = useCallback(() => {
    const records = (inventoryQuery.data?.itemsToResolve ??
      []) as InventoryRecord[];
    if (findIncompleteIncluded(records).length > 0) {
      setConfirmReassessVisible(true);
      return;
    }
    handleSubmit();
  }, [inventoryQuery.data, handleSubmit]);

  const handleConfirmReassess = useCallback(async () => {
    setConfirmReassessVisible(false);
    await excludeIncomplete();
    handleSubmit();
  }, [excludeIncomplete, handleSubmit]);

  const handleResolveConflict = useCallback(
    (
      fieldKey: string,
      recordIndex: number,
      resolvedValue: unknown,
      dbIdentifier?: string,
    ) => {
      // Find the record in itemsToResolve by dbIdentifier
      const items = (inventoryQuery.data?.itemsToResolve ??
        []) as InventoryRecord[];
      const idx = dbIdentifier
        ? items.findIndex((r) => r.dbIdentifier === dbIdentifier)
        : recordIndex;
      const record = items[idx];
      if (!record || idx < 0) return;
      const updated = { ...record, [fieldKey]: resolvedValue };
      updateMutation.mutate({
        token,
        recordIndex: idx,
        record: updated as any,
        comment: 'Conflict resolved manually',
        resolvedField: fieldKey,
      });
    },
    [token, updateMutation, inventoryQuery.data],
  );

  const handleToggleIncluded = useCallback(
    (recordIndex: number, included: boolean) => {
      // Get the current record and update only the included field
      const currentRecords = (inventoryQuery.data?.itemsToResolve ??
        []) as InventoryRecord[];
      const record = currentRecords[recordIndex];
      if (!record) return;
      updateMutation.mutate({
        token,
        recordIndex,
        record: { ...record, included } as any,
        comment: included
          ? 'Included record in migration'
          : 'Excluded record from migration',
      });
    },
    [token, updateMutation, inventoryQuery.data],
  );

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
        {t('reviewAssessmentIssues.noTaskMessage')}
      </Alert>
    );
  }

  const isCompleted = taskState.status === 'completed';
  const itemsToResolve = (inventoryQuery.data?.itemsToResolve ??
    []) as InventoryRecord[];
  const otherResults = (inventoryQuery.data?.otherResults ??
    []) as InventoryRecord[];
  const incompleteIncludedCount = findIncompleteIncluded(itemsToResolve).length;

  const allRecords = itemsToResolve.length > 0 ? itemsToResolve : otherResults;
  const sourceEngine = detectSourceEngine(allRecords);
  const activeFields = getFieldsForEngine(sourceEngine);
  const inputColumns = getInputColumnsForEngine(sourceEngine);

  const onFieldClick = revisionHistoryQuery.data ? handleFieldClick : undefined;

  return (
    <SpaceBetween size="m">
      {/* Show submitted status banner when task is completed */}
      {isCompleted && (
        <Alert type="success" header={t('common.reviewSubmitted')}>
          {t('reviewAssessmentIssues.submittedMessage', {
            revision: taskState.submittedRevisionId?.slice(0, 8),
          })}
        </Alert>
      )}

      {/* Items to Resolve Table — editable records matching the filter */}
      <Table
        data-testid="items-to-resolve-table"
        header={
          <Header
            variant="h2"
            description={t('reviewAssessmentIssues.itemsToResolveDescription')}
            counter={`(${itemsToResolve.length})`}
            actions={
              !isCompleted && itemsToResolve.length > 0 ? (
                <SpaceBetween direction="horizontal" size="xs">
                  <Button
                    onClick={excludeIncomplete}
                    loading={excluding}
                    disabled={
                      submitMutation.isPending || incompleteIncludedCount === 0
                    }
                    data-testid="btn-exclude-incomplete"
                  >
                    {t('reviewAssessmentIssues.excludeIncompleteAssessments')}
                  </Button>
                  <Button
                    variant="primary"
                    onClick={handleReassessClick}
                    loading={submitMutation.isPending}
                    disabled={excluding}
                    data-testid="btn-reassess"
                  >
                    {t('reviewAssessment.reAssess')}
                  </Button>
                </SpaceBetween>
              ) : undefined
            }
          >
            {isCompleted
              ? t('reviewAssessmentIssues.itemsToResolveReadOnly')
              : t('reviewAssessmentIssues.itemsToResolve')}
          </Header>
        }
        loading={inventoryQuery.isLoading}
        loadingText={t('assessment.loadingResults')}
        columnDefinitions={buildAssessmentColumnDefs({
          editable: !isCompleted,
          onEdit: setEditingIndex,
          onToggleIncluded: handleToggleIncluded,
          records: itemsToResolve,
          pending: updateMutation.isPending || excluding,
          t,
        })}
        items={itemsToResolve}
        empty={
          <Box textAlign="center" color="inherit" padding="l">
            <b>{t('reviewAssessmentIssues.noItemsToResolve')}</b>
          </Box>
        }
      />

      {/* Other Assessment Results — read-only, at the same level as the
          items-to-resolve table above (no outer wrapper) */}
      {otherResults.length > 0 && (
        <Table
          data-testid="other-assessment-results-table"
          header={
            <Header
              variant="h2"
              counter={`(${otherResults.length})`}
              description={t('reviewAssessmentIssues.otherResultsDescription')}
            >
              {t('reviewAssessmentIssues.otherResultsHeader')}
            </Header>
          }
          columnDefinitions={[
            // View button column
            {
              id: 'view-record',
              header: t('common.view'),
              cell: (item: InventoryRecord) => {
                const { recordIndex, disabled } = resolveRowAction(
                  otherResults,
                  item,
                );
                return (
                  <Button
                    iconName="status-info"
                    variant="icon"
                    disabled={disabled}
                    onClick={() => setViewingOtherIndex(recordIndex)}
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
                  <span style={excludedRowStyle}>{content}</span>
                ) : (
                  content
                );
              },
            },
            // Assessment status columns
            ...buildColumnDefs(
              ASSESSMENT_STATUS_COLUMNS,
              t,
              undefined,
              undefined,
              undefined,
              activeFields,
            ),
            // Recommendation / assessment output columns
            ...buildColumnDefs(
              ASSESSMENT_OUTPUT_COLUMNS,
              t,
              otherResults,
              revisionHistoryQuery.data,
              onFieldClick,
              activeFields,
            ),
          ]}
          items={otherResults}
          empty={
            <Box textAlign="center" color="inherit" padding="l">
              <b>{t('reviewAssessmentIssues.noOtherResults')}</b>
            </Box>
          }
        />
      )}

      {/* Edit modal for inventory fields. The recommendation-override tab is
          shown ONLY when the record being edited already has a manual override
          on a lever field — so a user can correct an out-of-bound override that
          caused a sizing failure, but the tab never appears on a first-time
          assessment (no manual rec edits yet). */}
      {!isCompleted &&
        (() => {
          const editingRecord =
            editingIndex !== null ? itemsToResolve[editingIndex] : null;
          const hasRecOverride =
            !!editingRecord &&
            !!revisionHistoryQuery.data &&
            hasManualEditForAnyField(
              revisionHistoryQuery.data,
              RECOMMENDATION_OVERRIDE_COLUMNS as string[],
              editingRecord.dbIdentifier,
            );
          return (
            <EditInventoryModal
              visible={editingIndex !== null}
              record={editingRecord}
              editableFields={[...inputColumns, ...METADATA_COLUMNS]}
              assessmentOutputFields={
                hasRecOverride ? RECOMMENDATION_OVERRIDE_COLUMNS : undefined
              }
              sourceEngine={sourceEngine}
              header={t('reviewAssessmentIssues.editInventoryRecord')}
              onDismiss={() => {
                setEditingIndex(null);
                setEditSaveError(null);
              }}
              onSave={handleEditSave}
              saving={updateMutation.isPending}
              saveError={editSaveError}
              revisionHistory={revisionHistoryQuery.data}
              recordIndex={findGlobalRecordIndex(
                revisionHistoryQuery.data,
                editingRecord?.dbIdentifier,
              )}
              onResolveConflict={handleResolveConflict}
            />
          );
        })()}

      {/* Confirm re-assessing while databases are still incomplete */}
      <Modal
        visible={confirmReassessVisible}
        onDismiss={() => setConfirmReassessVisible(false)}
        header={t('reviewAssessmentIssues.confirmReassessHeader')}
        data-testid="modal-confirm-reassess"
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button
                variant="link"
                onClick={() => setConfirmReassessVisible(false)}
                data-testid="btn-confirm-reassess-no"
              >
                {t('common.no')}
              </Button>
              <Button
                variant="primary"
                onClick={handleConfirmReassess}
                data-testid="btn-confirm-reassess-yes"
              >
                {t('common.yes')}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        {t('reviewAssessmentIssues.confirmReassessMessage')}
      </Modal>

      {/* Read-only view modal for other assessment results */}
      <ViewInventoryModal
        visible={viewingOtherIndex !== null}
        record={
          viewingOtherIndex !== null ? otherResults[viewingOtherIndex] : null
        }
        displayFields={[
          ...inputColumns,
          ...METADATA_COLUMNS,
          ...ALL_ASSESSMENT_COLUMNS,
        ]}
        sourceEngine={sourceEngine}
        header={t('assessment.viewRecordDetails')}
        onDismiss={() => setViewingOtherIndex(null)}
        revisionHistory={revisionHistoryQuery.data}
        recordIndex={findGlobalRecordIndex(
          revisionHistoryQuery.data,
          viewingOtherIndex !== null
            ? otherResults[viewingOtherIndex]?.dbIdentifier
            : undefined,
        )}
      />
      {revisionHistoryQuery.data && (
        <FieldHistoryPanel
          selection={historySelection}
          revisionHistory={revisionHistoryQuery.data}
          onDismiss={dismissHistory}
          onResolveConflict={!isCompleted ? handleResolveConflict : undefined}
        />
      )}
    </SpaceBetween>
  );
};

// ─── Wrapper with providers ──────────────────────────────────────────────────

interface ReviewAssessmentIssuesExtensionParams {
  token: string;
  engineUrl: string;
  migrationId: string;
  navigate: (path: string) => void;
}

const ReviewAssessmentIssues: React.FC<{
  params: ReviewAssessmentIssuesExtensionParams;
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
        <ReviewAssessmentIssuesContent
          token={token}
          migrationId={migrationId}
          engineUrl={engineUrl}
          navigate={navigate}
        />
      </EngineDatabaseApiContext.TRPCProvider>
    </QueryClientProvider>
  );
};

export default ReviewAssessmentIssues;
