/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, {
  useCallback,
  useMemo,
  useState,
  useEffect,
  useRef,
} from 'react';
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
import ButtonDropdown from '@cloudscape-design/components/button-dropdown';
import Box from '@cloudscape-design/components/box';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Container from '@cloudscape-design/components/container';
import Modal from '@cloudscape-design/components/modal';
import Header from '@cloudscape-design/components/header';
import Table from '@cloudscape-design/components/table';
import Badge from '@cloudscape-design/components/badge';
import Popover from '@cloudscape-design/components/popover';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import AssessmentStatusIndicator from './AssessmentStatusIndicator';
import {
  FIELDS,
  INVENTORY_INPUT_COLUMNS,
  ASSESSMENT_STATUS_COLUMNS,
  RECOMMENDATION_OVERRIDE_COLUMNS,
  METADATA_COLUMNS,
  detectSourceEngine,
  getFieldsForEngine,
  getInputColumnsForEngine,
  getRecommendationColumnsForEngine,
  hasLaborCostData,
  CURRENCY_FIELD_KEYS,
  formatUsd,
  type FieldDef,
  type InventoryRecord,
} from './inventory-fields';
import EditInventoryModal from './EditInventoryModal';
import {
  buildIncludedColumnDef,
  excludedCellStyle,
  resolveRowAction,
} from './included-toggle';
import PricingCalculatorLink from './pricing-calculator/PricingCalculatorLink';
import { usePricingCalculatorEnabled } from './pricing-calculator/usePricingCalculatorEnabled';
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
import { downloadAssessmentResultsCsv } from './assessment-export';
import {
  downloadReportMarkdown,
  downloadReportPdf,
  splitReportTitle,
} from './report-export';
import { reportMarkdownComponents } from './report-markdown';
import { isReportOutdated } from './report-freshness';
import { databasesMissingMigrationSchemas } from '@mat/engine-database-api/dist/schema/migration-schemas-required.js';

// ─── Helper: build column definitions ────────────────────────────────────────

function buildColumnDefs(
  columns: (keyof InventoryRecord)[],
  t: (key: string, options?: Record<string, unknown>) => string,
  records?: InventoryRecord[],
  revisionHistory?: import('@mat/engine-database-api').IRevisionHistory,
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
            <span
              data-testid={`cell-assessmentStatus-${item.dbIdentifier}`}
              style={excludedCellStyle(item)}
            >
              <AssessmentStatusIndicator status={status} />
            </span>
          );
        },
      };
    }
    if (key === 'assessmentStatusReason') {
      return {
        id: key as string,
        header: t(field.labelKey),
        cell: (item: InventoryRecord) => {
          const reason = item.assessmentStatusReason;
          if (!reason) return '-';
          return (
            <span style={excludedCellStyle(item)}>
              <Badge color="red">{reason.replace(/_/g, ' ')}</Badge>
            </span>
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
              <span style={excludedCellStyle(item)}>
                {t('assessment.assessmentEventTrail')}
              </span>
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
        } else if (
          CURRENCY_FIELD_KEYS.has(key as string) &&
          typeof val === 'number'
        ) {
          content = formatUsd(val);
        } else {
          content = String(val);
        }
        return (
          <span
            data-testid={`cell-${key as string}-${item.dbIdentifier}`}
            style={excludedCellStyle(item)}
          >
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

/**
 * Scroll the page back to the top.
 *
 * Finalizing surfaces the "Review submitted" alert at the very top of the page,
 * but the button that triggers it sits below a long results table — so without
 * this the user is left staring at the table with no visible confirmation. The
 * Piral shell renders inside Cloudscape's `AppLayoutToolbar` without
 * `disableBodyScroll`, so the document is the scroll container. Guarded for
 * non-browser environments.
 */
function scrollPageToTop(): void {
  if (typeof window === 'undefined') return;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ─── Main Review Assessment Content ──────────────────────────────────────────

const ReviewAssessmentContent: React.FC<{
  token: string;
  engineUrl: string;
  migrationId: string;
  navigate: (path: string) => void;
}> = ({ token, engineUrl, migrationId, navigate }) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editSaveError, setEditSaveError] = useState<string | null>(null);
  const { historySelection, handleFieldClick, dismissHistory } =
    useFieldHistorySelection();

  // Whether the AWS Pricing Calculator integration is enabled for this engine
  // (configured on the engine's Settings tab, persisted by the engine,
  // live-updated).
  const pricingCalculatorEnabled = usePricingCalculatorEnabled(engineUrl);

  // Subscribe to progress to detect when report is ready
  const trpcClientRef = useRef(
    useMemo(() => createEngineDatabaseApiClient(engineUrl), [engineUrl]),
  );

  const [reportReady, setReportReady] = useState(false);
  const [reportGenerated, setReportGenerated] = useState(false);
  // Bumped every time the engine starts a *fresh* report generation, which it
  // does whenever a row's include/exclude switch is flipped. The progress
  // subscription below completes once a report is ready, so observing the next
  // one needs a new subscription — hence an epoch rather than a boolean.
  const [reportEpoch, setReportEpoch] = useState(0);
  // Confirmation modal shown when Finalize is clicked while the report is
  // still generating — lets them skip report generation and continue.
  // Why the finalize confirmation is up, or null when it isn't. `generating` —
  // the report is still being written; `outdated` — a report exists but covers
  // an earlier include/exclude set, so finalizing on it would be finalizing on
  // the wrong thing.
  const [finalizeConfirm, setFinalizeConfirm] = useState<
    null | 'generating' | 'outdated'
  >(null);

  // Report export (PDF is async → track in-progress + surface any error).
  const reportContentRef = useRef<HTMLDivElement>(null);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // Pulling the task state on the subscription's ready signal is what makes the
  // report refetch below reliable. `reportReady` turning true switches the
  // task-state poll off, so without this the newest state we hold could be
  // whatever the last 2s poll happened to return — taken before the engine
  // recorded the regenerated revision. `reportRevisionId` would then never
  // change, the report would never be re-fetched, and the user would read (and
  // finalize on) the previous one. Via a ref because the query is declared
  // below, and so the subscription doesn't re-run when it changes identity.
  const refetchTaskStateRef = useRef<(() => void) | null>(null);
  // Derived after the loading/error early-returns, so the finalize handler —
  // declared before them — reads it through a ref.
  const reportOutdatedRef = useRef(false);

  useEffect(() => {
    const settled = () => {
      setReportReady(true);
      refetchTaskStateRef.current?.();
    };
    const subscription =
      trpcClientRef.current.reviewAssessment.progress.subscribe(
        { token },
        {
          onData: (data) => {
            if (data.reportGenerated) {
              setReportGenerated(true);
            }
            if (data.status === 'ready' || data.status === 'completed') {
              settled();
            }
          },
          onError: (err) => {
            console.error(
              '[ReviewAssessment] Progress subscription error:',
              err,
            );
          },
          onComplete: settled,
        },
      );
    return () => {
      subscription.unsubscribe();
    };
  }, [token, reportEpoch]);

  // Load task state
  const taskStateQuery = useQuery({
    ...api.reviewAssessment.getState.queryOptions({ token }),
    refetchInterval: reportReady ? false : 2000,
  });
  refetchTaskStateRef.current = () => void taskStateQuery.refetch();

  // Load inventory data
  const inventoryQuery = useQuery({
    ...api.reviewAssessment.getInventory.queryOptions({ token }),
    enabled: !!taskStateQuery.data?.currentRevisionId,
    retry: false,
  });

  // Load the recommendation report markdown. Gated on reportGenerated (not just
  // reportReady): submitting/accepting flips the task to 'completed' — which
  // flips reportReady — but the report file may not exist yet if the user
  // skipped generation, so fetching it would throw PRECONDITION_FAILED. Only
  // fetch once the backend confirms the report was actually generated.
  const reportQuery = useQuery({
    ...api.reviewAssessment.getReport.queryOptions({ token }),
    enabled: reportGenerated,
    retry: false,
  });

  // A regenerated report is written to the same file and served under the same
  // query key, so nothing invalidates the cached markdown — re-fetch it
  // whenever the engine reports a different revision on disk.
  //
  // Keyed on the revision rather than on `reportGenerated` going true: the
  // engine records a render as soon as it lands, even when a newer revision
  // means the task is not `ready` yet, so `reportGenerated` can flip true on an
  // intermediate render and never change again — and a refetch keyed on it
  // would leave the final report unfetched.
  const reportRevisionId = taskStateQuery.data?.reportRevisionId;
  const refetchReport = reportQuery.refetch;
  useEffect(() => {
    if (!reportGenerated || !reportRevisionId) return;
    void refetchReport();
  }, [reportGenerated, reportRevisionId, refetchReport]);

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

  // Update record mutation — always sends editSection: 'inventory' since
  // the modal now combines both inventory and assessment output fields.
  // Assessment output edits are included in the record but the editSection
  // controls whether inventoryEdited is set on the backend.
  const updateMutation = useMutation(
    api.reviewAssessment.updateRecord.mutationOptions({
      onSuccess: (data) => {
        setEditingIndex(null);
        inventoryQuery.refetch();
        taskStateQuery.refetch();
        revisionHistoryQuery.refetch();
        // Excluding or re-including a database rescopes the report, so the
        // engine regenerates it. Re-arm the progress subscription (and show the
        // generating spinner again) so the new report is picked up.
        // `reportGenerated` is deliberately left alone: it means "a report
        // exists", which is still true while the next one renders. The spinner
        // is driven by the task's `generating_report` status plus `reportReady`.
        if (data.reportRegenerating) {
          setReportReady(false);
          setReportEpoch((epoch) => epoch + 1);
        }
      },
      onError: (error: any) => {
        console.error('Update failed:', error.message);
        // Surfaces the server's refusal of an edit (e.g. a collector-only
        // field).
        setEditSaveError(error.message);
      },
    }),
  );

  // Reset inventory mutation
  const resetMutation = useMutation(
    api.reviewAssessment.resetInventory.mutationOptions({
      onSuccess: () => {
        inventoryQuery.refetch();
        taskStateQuery.refetch();
      },
      onError: (error: any) => {
        console.error('Reset failed:', error.message);
      },
    }),
  );

  // Submit mutation
  const submitMutation = useMutation(
    api.reviewAssessment.submit.mutationOptions({
      onSuccess: () => {
        taskStateQuery.refetch();
      },
      onError: (error: any) => {
        console.error('Submit failed:', error.message);
      },
    }),
  );

  const handleReset = useCallback(() => {
    resetMutation.mutate({ token });
  }, [token, resetMutation]);

  const handleEditSave = useCallback(
    (record: InventoryRecord, comment: string) => {
      if (editingIndex === null) return;

      setEditSaveError(null);

      // Determine whether any inventory input fields were changed.
      // If only assessment output fields changed, use 'assessment_output'
      // so the backend does NOT set inventoryEdited.
      const currentRecords = (inventoryQuery.data?.records ??
        []) as InventoryRecord[];
      const original = currentRecords[editingIndex];
      const currentInputColumns = getInputColumnsForEngine(
        detectSourceEngine(
          (inventoryQuery.data?.records as InventoryRecord[]) ?? [],
        ),
      );
      const inventoryFieldsChanged = original
        ? currentInputColumns.some((key) => {
            const origVal = String(original[key] ?? '');
            const newVal = String(record[key] ?? '');
            return origVal !== newVal;
          })
        : true;

      updateMutation.mutate({
        token,
        recordIndex: editingIndex,
        record: record as any,
        editSection: inventoryFieldsChanged ? 'inventory' : 'assessment_output',
        comment,
      });
    },
    [editingIndex, inventoryQuery.data, token, updateMutation],
  );

  const handleSubmit = useCallback(() => {
    submitMutation.mutate({ token });
  }, [token, submitMutation]);

  // Finalize assessment. Confirm first if the report is still being written, or
  // if the one on screen was built for an earlier include/exclude set — the
  // user is about to hand the migration on, and in both cases the report they
  // are looking at is not the one for what they are handing on. Finalizing is
  // never blocked, only acknowledged: a report that cannot be regenerated must
  // not become a dead end.
  const handleFinalizeClick = useCallback(() => {
    const reason = !reportReady
      ? ('generating' as const)
      : reportOutdatedRef.current
        ? ('outdated' as const)
        : null;
    if (reason) {
      setFinalizeConfirm(reason);
      return;
    }
    scrollPageToTop();
    handleSubmit();
  }, [reportReady, handleSubmit]);

  const handleConfirmFinalize = useCallback(() => {
    setFinalizeConfirm(null);
    scrollPageToTop();
    handleSubmit();
  }, [handleSubmit]);

  const handleExport = useCallback(() => {
    const exportRecords = (inventoryQuery.data?.records ??
      []) as InventoryRecord[];
    if (exportRecords.length === 0) return;
    downloadAssessmentResultsCsv(exportRecords, migrationId, t);
  }, [inventoryQuery.data, migrationId, t]);

  const reportMarkdown = reportQuery.data?.markdown;

  // The report's own H1 becomes the section heading, so the rendered body starts
  // at the first section. Exports still carry the title — see `splitReportTitle`.
  const { title: reportTitle, body: reportBody } = useMemo(
    () => splitReportTitle(reportMarkdown ?? ''),
    [reportMarkdown],
  );

  const handleExportReportMarkdown = useCallback(() => {
    if (!reportMarkdown) return;
    setExportError(null);
    // Exports the untouched markdown, title included.
    downloadReportMarkdown(reportMarkdown, migrationId);
  }, [reportMarkdown, migrationId]);

  const handleExportReportPdf = useCallback(async () => {
    if (!reportContentRef.current) return;
    setExportError(null);
    setExportingPdf(true);
    try {
      // The captured DOM has no title (it is the section heading), so hand it to
      // the exporter to draw above the capture.
      await downloadReportPdf(
        reportContentRef.current,
        migrationId,
        reportTitle ?? t('reviewAssessment.reportTitle'),
      );
    } catch (err) {
      console.error('[ReviewAssessment] PDF export failed:', err);
      setExportError(
        err instanceof Error ? err.message : t('reviewAssessment.exportError'),
      );
    } finally {
      setExportingPdf(false);
    }
  }, [migrationId, reportTitle, t]);

  const handleExportReport = useCallback(
    (id: string) => {
      if (id === 'pdf') void handleExportReportPdf();
      else if (id === 'markdown') handleExportReportMarkdown();
    },
    [handleExportReportPdf, handleExportReportMarkdown],
  );

  const handleResolveConflict = useCallback(
    (fieldKey: string, recordIndex: number, resolvedValue: unknown) => {
      const records = (inventoryQuery.data?.records ?? []) as InventoryRecord[];
      const record = records[recordIndex];
      if (!record) return;
      const updated = { ...record, [fieldKey]: resolvedValue };
      updateMutation.mutate({
        token,
        recordIndex,
        record: updated as any,
        editSection: 'inventory',
        comment: 'Conflict resolved manually',
        resolvedField: fieldKey,
      });
    },
    [token, updateMutation, inventoryQuery.data],
  );

  /**
   * Exclude a successfully-assessed database from the migration (or put it
   * back). The record is kept — it stays in the revision and on screen, dimmed
   * — so the choice is reversible right up to finalizing.
   *
   * Sent as an `assessment_output` edit on purpose: an `inventory` edit sets
   * `inventoryEdited`, which disables Finalize and makes the workflow loop back
   * through a full re-assessment. Excluding a database needs neither. The
   * engine spots the inclusion change itself and regenerates the report (see
   * `updateMutation.onSuccess`).
   */
  const handleToggleIncluded = useCallback(
    (recordIndex: number, included: boolean) => {
      const currentRecords = (inventoryQuery.data?.records ??
        []) as InventoryRecord[];
      const record = currentRecords[recordIndex];
      if (!record) return;
      updateMutation.mutate({
        token,
        recordIndex,
        record: { ...record, included } as any,
        editSection: 'assessment_output',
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
        {t('reviewAssessment.noTaskMessage')}
      </Alert>
    );
  }

  const isCompleted = taskState.status === 'completed';
  const isGeneratingReport = taskState.status === 'generating_report';
  const inventoryEdited = taskState.inventoryEdited ?? false;
  const records = (inventoryQuery.data?.records ?? []) as InventoryRecord[];

  const sourceEngine = detectSourceEngine(records);
  const activeFields = getFieldsForEngine(sourceEngine);
  const inputColumns = getInputColumnsForEngine(sourceEngine);

  const isGenerating = isGeneratingReport && !reportReady;

  // The report on disk may legitimately lag the table: a regeneration that
  // failed, or one abandoned because the inventory kept moving. The task still
  // reads `ready` in both cases, so without this the user would be shown a
  // report for a different inclusion set with nothing to say so.
  const reportOutdated = isReportOutdated({
    reportGenerated,
    reportExcludedDbIdentifiers: taskState.reportExcludedDbIdentifiers,
    currentExcludedDbIdentifiers: records
      .filter((r) => r.included === false)
      .map((r) => r.dbIdentifier ?? ''),
    generating: isGenerating,
    inventoryLoaded: !!inventoryQuery.data,
  });
  reportOutdatedRef.current = reportOutdated;

  const onFieldClick = revisionHistoryQuery.data ? handleFieldClick : undefined;

  // A DataPump + DMS database without migration schemas cannot get its IaC
  // generated, and after this page the schemas can no longer be edited, so the
  // assessment is not finalized until they are set (the engine refuses too).
  const missingMigrationSchemas = databasesMissingMigrationSchemas(records);

  return (
    <SpaceBetween size="m">
      {isCompleted && (
        <Alert
          type="success"
          header={t('common.reviewSubmitted')}
          action={
            !inventoryEdited && migrationId ? (
              <SpaceBetween size="xs" direction="horizontal">
                <Button
                  onClick={() =>
                    navigate(`/migrations/${migrationId}/plan-waves`)
                  }
                >
                  {t('reviewAssessment.goToPlanWaves')}
                </Button>
                <Button onClick={() => navigate(`/migrations/${migrationId}`)}>
                  {t('reviewAssessment.goToTaskBoard')}
                </Button>
              </SpaceBetween>
            ) : undefined
          }
        >
          {t('reviewAssessment.submittedMessage')}{' '}
          {inventoryEdited
            ? t('reviewAssessment.submittedEditedMessage')
            : t('reviewAssessment.submittedProceedMessage')}
        </Alert>
      )}

      {!isCompleted && missingMigrationSchemas.length > 0 && (
        <Alert
          type="error"
          header={t('reviewAssessment.migrationSchemasMissingHeader', {
            count: missingMigrationSchemas.length,
          })}
          data-testid="migration-schemas-missing"
        >
          <SpaceBetween size="xs">
            <Box variant="p">
              {t('reviewAssessment.migrationSchemasMissingMessage', {
                count: missingMigrationSchemas.length,
                databases: missingMigrationSchemas.join(', '),
              })}
            </Box>
            <Box variant="p">
              {t('reviewAssessment.migrationSchemasMissingHowToFix')}
            </Box>
          </SpaceBetween>
        </Alert>
      )}

      {/* Recommendation summary — shows a spinner while generating, markdown
          report when ready. The report's title is the container's heading rather
          than the first line of the rendered body, so it reads as one section
          instead of a title stacked on a title. Exports put it back (see
          `splitReportTitle`), since a downloaded file has no section around it. */}
      <Container
        data-testid="recommendation-summary"
        header={
          <Header
            variant="h2"
            actions={
              <ButtonDropdown
                loading={exportingPdf}
                disabled={!reportMarkdown}
                data-testid="btn-export-report"
                items={[
                  {
                    id: 'pdf',
                    text: t('reviewAssessment.exportReportPdf'),
                    iconName: 'file',
                  },
                  {
                    id: 'markdown',
                    text: t('reviewAssessment.exportReportMarkdown'),
                    iconName: 'download',
                  },
                ]}
                onItemClick={({ detail }) => handleExportReport(detail.id)}
              >
                {t('reviewAssessment.exportReport')}
              </ButtonDropdown>
            }
          >
            {t('reviewAssessment.reportTitle')}
          </Header>
        }
      >
        {isGenerating ? (
          // Report generation waits on a model prose call, so there is no honest
          // percentage to show — an indeterminate spinner with a status line is
          // the truthful shape.
          <Box padding="l" textAlign="center" data-testid="report-generating">
            <SpaceBetween size="s">
              <Spinner size="large" />
              <Box variant="strong">
                {t('reviewAssessment.generatingReport')}
              </Box>
              <Box color="text-body-secondary">
                {t('reviewAssessment.generatingReportDescription')}
              </Box>
            </SpaceBetween>
          </Box>
        ) : reportQuery.isLoading ? (
          <Box padding="l" textAlign="center">
            <Spinner size="large" />
          </Box>
        ) : reportQuery.error ? (
          <Alert type="error" header={t('reviewAssessment.errorLoadingReport')}>
            {reportQuery.error.message}
          </Alert>
        ) : reportQuery.data?.markdown ? (
          <SpaceBetween size="s">
            {/* The report covers an earlier include/exclude set — say so above
                it rather than letting it read as current. */}
            {reportOutdated && (
              <Alert type="warning" data-testid="report-outdated-warning">
                {t('reviewAssessment.reportOutdatedWarning')}
              </Alert>
            )}
            {exportError && (
              <Alert
                type="error"
                dismissible
                onDismiss={() => setExportError(null)}
                header={t('reviewAssessment.exportError')}
              >
                {exportError}
              </Alert>
            )}
            {/* Ref'd node is the exact DOM captured for PDF export. The
                testid scopes it for tests: reading the whole container would
                also pick up the out-of-date warning above, so a warning
                appearing would read as the report having changed. */}
            <div ref={reportContentRef} data-testid="report-body">
              <Box padding="s">
                <Markdown
                  remarkPlugins={[remarkGfm]}
                  components={reportMarkdownComponents}
                >
                  {reportBody}
                </Markdown>
              </Box>
            </div>
          </SpaceBetween>
        ) : (
          <Box padding="l" textAlign="center" color="text-body-secondary">
            {t('reviewAssessment.noReportAvailable')}
          </Box>
        )}
      </Container>

      {/* Single Assessment Results Table with all 3 action buttons */}
      <Table
        data-testid="assessment-results-table"
        header={
          <Header
            variant="h2"
            description={`Migration: ${migrationId}`}
            actions={
              <SpaceBetween direction="horizontal" size="xs">
                <Button
                  iconName="download"
                  onClick={handleExport}
                  disabled={records.length === 0}
                  data-testid="btn-export-csv"
                >
                  {t('reviewAssessment.exportResults')}
                </Button>
                {!isCompleted && (
                  <Button
                    onClick={handleReset}
                    loading={resetMutation.isPending}
                    disabled={!inventoryEdited}
                    data-testid="btn-undo-edits"
                  >
                    {t('reviewAssessment.undoEdits')}
                  </Button>
                )}
                {!isCompleted && (
                  <Button
                    variant="primary"
                    onClick={handleSubmit}
                    loading={submitMutation.isPending}
                    disabled={!inventoryEdited}
                    data-testid="btn-reassess"
                  >
                    {t('reviewAssessment.reAssess')}
                  </Button>
                )}
                {!isCompleted && (
                  <Button
                    variant="primary"
                    onClick={handleFinalizeClick}
                    loading={submitMutation.isPending}
                    disabled={
                      inventoryEdited || missingMigrationSchemas.length > 0
                    }
                    data-testid="btn-accept"
                  >
                    {t('reviewAssessment.finalizeAssessment')}
                  </Button>
                )}
              </SpaceBetween>
            }
          >
            {isCompleted
              ? t('reviewAssessment.resultsHeaderReadOnly')
              : t('reviewAssessment.resultsHeader')}
          </Header>
        }
        loading={inventoryQuery.isLoading}
        loadingText={t('assessment.loadingResults')}
        columnDefinitions={[
          // Include/exclude switch — the same control as on "Review assessment
          // issues". Disabled once the assessment is finalized, so the choices
          // made before finalizing stay visible but can no longer be changed.
          buildIncludedColumnDef({
            editable: !isCompleted,
            onToggleIncluded: handleToggleIncluded,
            records,
            pending: updateMutation.isPending,
            t,
          }),
          // Edit pencil column — opens modal with assessment outputs at top + inventory fields
          ...(!isCompleted
            ? [
                {
                  id: 'edit-record',
                  header: t('common.edit'),
                  cell: (item: InventoryRecord) => {
                    const { recordIndex, disabled } = resolveRowAction(
                      records,
                      item,
                      { pending: updateMutation.isPending },
                    );
                    return (
                      <Button
                        iconName="edit"
                        variant="icon"
                        disabled={disabled}
                        onClick={() => setEditingIndex(recordIndex)}
                        ariaLabel={t('common.editRecordAriaLabel')}
                        data-testid={`btn-edit-record-${item.dbIdentifier}`}
                      />
                    );
                  },
                },
              ]
            : []),
          // Database identifier for context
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
          // Assessment status columns (read-only in table)
          ...buildColumnDefs(
            ASSESSMENT_STATUS_COLUMNS,
            t,
            undefined,
            undefined,
            undefined,
            activeFields,
          ),
          // Assessment output columns (editable via modal). Engine-aware so
          // SQL Server also shows the unbundled-licensing breakdown columns.
          ...buildColumnDefs(
            getRecommendationColumnsForEngine(sourceEngine, {
              includeLaborCost: hasLaborCostData(records),
            }),
            t,
            records,
            revisionHistoryQuery.data,
            onFieldClick,
            activeFields,
          ),
          // AWS Pricing Calculator link — one clickable link per database row,
          // placed at the right end of the table. Only shown when the engine's
          // "Enable AWS Pricing Calculator Integration" setting is on.
          ...(pricingCalculatorEnabled
            ? [
                {
                  id: 'pricingCalculator',
                  header: t('pricingCalculator.columnHeader'),
                  cell: (item: InventoryRecord) => {
                    const { recordIndex, disabled } = resolveRowAction(
                      records,
                      item,
                    );
                    return (
                      <PricingCalculatorLink
                        token={token}
                        recordIndex={recordIndex}
                        // An unresolvable row has no record to price, so the
                        // link renders as plain text rather than building an
                        // estimate for index -1.
                        hasRecommendation={
                          !disabled &&
                          !!item.recInstanceType &&
                          item.assessmentStatus === 'success'
                        }
                      />
                    );
                  },
                },
              ]
            : []),
        ]}
        items={records}
        empty={
          <Box textAlign="center" color="inherit" padding="l">
            <b>{t('assessment.noResults')}</b>
          </Box>
        }
      />

      {/* Edit modal: assessment outputs in a separate group at the top, inventory fields below */}
      {!isCompleted && (
        <EditInventoryModal
          visible={editingIndex !== null}
          record={editingIndex !== null ? records[editingIndex] : null}
          editableFields={[...inputColumns, ...METADATA_COLUMNS]}
          assessmentOutputFields={RECOMMENDATION_OVERRIDE_COLUMNS}
          sourceEngine={sourceEngine}
          header={t('reviewAssessment.editRecord')}
          onDismiss={() => {
            setEditingIndex(null);
            setEditSaveError(null);
          }}
          onSave={handleEditSave}
          saving={updateMutation.isPending}
          revisionHistory={revisionHistoryQuery.data}
          recordIndex={editingIndex ?? undefined}
          onResolveConflict={handleResolveConflict}
          saveError={editSaveError}
        />
      )}
      {revisionHistoryQuery.data && (
        <FieldHistoryPanel
          selection={historySelection}
          revisionHistory={revisionHistoryQuery.data}
          onDismiss={dismissHistory}
          onResolveConflict={!isCompleted ? handleResolveConflict : undefined}
        />
      )}

      {/* Finalize confirmation: the report is still generating, or the one on
          screen covers an earlier include/exclude set. Yes → finalize anyway;
          No → cancel. */}
      <Modal
        visible={finalizeConfirm !== null}
        onDismiss={() => setFinalizeConfirm(null)}
        header={t(
          finalizeConfirm === 'outdated'
            ? 'reviewAssessment.reportOutdatedConfirmHeader'
            : 'reviewAssessment.skipReportConfirmHeader',
        )}
        data-testid="skip-report-confirm"
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button
                variant="link"
                onClick={() => setFinalizeConfirm(null)}
                data-testid="btn-skip-report-no"
              >
                {t('common.no')}
              </Button>
              <Button
                variant="primary"
                onClick={handleConfirmFinalize}
                loading={submitMutation.isPending}
                data-testid="btn-skip-report-yes"
              >
                {t('common.yes')}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        {t(
          finalizeConfirm === 'outdated'
            ? 'reviewAssessment.reportOutdatedConfirmMessage'
            : 'reviewAssessment.skipReportConfirmMessage',
        )}
      </Modal>
    </SpaceBetween>
  );
};

// ─── Wrapper with providers ──────────────────────────────────────────────────

interface ReviewAssessmentExtensionParams {
  token: string;
  engineUrl: string;
  migrationId: string;
  navigate: (path: string) => void;
}

const ReviewAssessment: React.FC<{
  params: ReviewAssessmentExtensionParams;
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
        <ReviewAssessmentContent
          token={token}
          engineUrl={engineUrl}
          migrationId={migrationId}
          navigate={navigate}
        />
      </EngineDatabaseApiContext.TRPCProvider>
    </QueryClientProvider>
  );
};

export default ReviewAssessment;
