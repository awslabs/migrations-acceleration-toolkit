/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  EngineDatabaseApiContext,
  createEngineDatabaseApiClient,
  useEngineDatabaseApi,
} from './api-client';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
/**
 * MigrationOverview — migration-level pilet extension for the database engine.
 *
 * Rendered on the /migrations/$executionId page (not per-task).
 * Receives migrationId and engineUrl but NO task token.
 *
 * Layout:
 * ┌─────────────────────────────┬──────────────────────────────┐
 * │  Database Inventory Table   │  Contextual Statistics Chart │
 * │  (max 8 rows, paginated)    │  - Pre-assessment: status    │
 * │                             │  - Post-assessment: platform │
 * └─────────────────────────────┴──────────────────────────────┘
 */
import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  isRecognisedRecommendationTarget,
  recommendationTargetLabel,
} from './recommendation-label';

import Box from '@cloudscape-design/components/box';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import Header from '@cloudscape-design/components/header';
import type { InventoryRecord } from './inventory-fields';
import Pagination from '@cloudscape-design/components/pagination';
import PieChart from '@cloudscape-design/components/pie-chart';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table from '@cloudscape-design/components/table';
import Toggle from '@cloudscape-design/components/toggle';

import AssessmentStatusIndicator from './AssessmentStatusIndicator';
import { ExecutionTaskGlossary } from './ExecutionTaskGlossary';

// ─── Types ────────────────────────────────────────────────────────────────────

const PAGE_SIZE = 8;

// ─── Assessment status badge ──────────────────────────────────────────────────

function AssessmentStatusBadge({ status }: { status: string | undefined }) {
  if (!status) return <Box color="text-body-secondary">—</Box>;
  return <AssessmentStatusIndicator status={status} />;
}

// ─── Pie chart colour palette ─────────────────────────────────────────────────

const SLICE_COLORS: Record<string, string> = {
  // Assessment failure — always red
  Failed: '#d13212',
  // Platform + license model — blues and purples, no success/warning
  // connotations. Keys match the `<platform> (<license>)` slice labels. Legacy
  // combined values need no entries of their own: `recommendationTargetLabel`
  // normalizes them, so a pre-split `rds-li` record colours as `rds (li)`.
  'rds (li)': '#0972d3', // AWS blue
  'rds (byom)': '#2ea597', // teal
  'rds (byol)': '#5a6ea1', // slate blue
  'rds-custom (li)': '#8456ce', // purple
  'rds-custom (byom)': '#a26fe0', // light purple
  'rds-custom (byol)': '#6b4ba8', // deep purple
  'ec2 (byol)': '#3d5a99', // deep blue
  'ec2 (byom)': '#2f4a80', // darker deep blue
  // Not yet assessed
  'Not Assessed': '#879596',
};

/**
 * Colour for a slice whose label is not in {@link SLICE_COLORS} — an
 * unrecognised `recTargetPlatform`, which `recommendationTargetLabel` passes
 * through deliberately rather than dropping.
 *
 * Deliberately NOT the 'Not Assessed' grey: sharing it made an unexpected value
 * read as an unassessed database, which is the one reading that guarantees
 * nobody investigates it.
 */
const UNKNOWN_SLICE_COLOR = '#b88c2e'; // amber — unrecognised, needs a look

// ─── Main Content ─────────────────────────────────────────────────────────────

const MigrationOverviewContent: React.FC<{
  migrationId: string;
}> = ({ migrationId }) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const [currentPage, setCurrentPage] = useState(1);

  // Fetch the latest inventory for this migration
  const { data: inventoryData, isLoading: inventoryLoading } = useQuery(
    api.migration.getLatestInventory.queryOptions({ migrationId }),
  );

  const records: InventoryRecord[] = useMemo(
    () => (inventoryData?.records ?? []) as InventoryRecord[],
    [inventoryData?.records],
  );

  // Determine whether assessment has completed by checking inventory records
  const assessmentComplete = useMemo(
    () => records.some((r) => r.assessmentStatus != null),
    [records],
  );

  // Paginate records
  const totalPages = Math.max(1, Math.ceil(records.length / PAGE_SIZE));
  const pagedRecords = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return records.slice(start, start + PAGE_SIZE);
  }, [records, currentPage]);

  // ── Unified pie data ────────────────────────────────────────────────────────
  // Per record:
  //   - assessmentStatus === 'failure' → error code label (all red shades)
  //   - recTargetPlatform present      → "platform (license model)" slice
  //   - otherwise                      → "Not Assessed" (grey)
  //
  // Failed slices are broken down by assessmentErrorCode so users can see
  // which error codes are most prevalent. All failure slices use red shades.
  const pieData = useMemo(() => {
    const counts: Record<string, number> = {};
    const isFailure: Record<string, boolean> = {};

    for (const r of records) {
      let key: string;
      let failure = false;
      if (r.assessmentStatus === 'failure') {
        // Use error code if available, otherwise generic "Failed"
        key = r.assessmentErrorCode
          ? `Incomplete: ${r.assessmentErrorCode}`
          : 'Incomplete';
        failure = true;
      } else if (r.recTargetPlatform) {
        // Platform and license model are separate recommendation fields, so the
        // slice reports both — otherwise an RDS BYOM and an RDS License
        // Included recommendation would be indistinguishable. Normalized so a
        // legacy combined value does not split one recommendation across two
        // slices (see recommendation-label).
        // Non-null: this branch only runs when `recTargetPlatform` is set,
        // which is the one input the label needs.
        key = recommendationTargetLabel(r) as string;
      } else {
        key = 'Not Assessed';
      }
      counts[key] = (counts[key] ?? 0) + 1;
      if (failure) isFailure[key] = true;
    }

    // Generate distinct red shades for failure slices so they remain
    // visually distinguishable while all clearly indicating failure.
    const failureKeys = Object.keys(counts).filter((k) => isFailure[k]);
    const RED_SHADES = [
      '#d13212', // primary red
      '#b0290f',
      '#8e200c',
      '#c0392b',
      '#e74c3c',
      '#ff6b6b',
    ];

    return Object.entries(counts).map(([title, value]) => {
      let color: string;
      if (isFailure[title]) {
        const failureIdx = failureKeys.indexOf(title);
        color = RED_SHADES[failureIdx % RED_SHADES.length];
      } else {
        color = SLICE_COLORS[title] ?? UNKNOWN_SLICE_COLOR;
      }
      return { title, value, color };
    });
  }, [records]);

  const hasInventory = records.length > 0;

  return (
    <SpaceBetween size="m">
      <ColumnLayout columns={2}>
        {/* ── Inventory Table ─────────────────────────────────────────────── */}
        <Table
          header={
            <Header
              variant="h2"
              counter={hasInventory ? `(${records.length})` : undefined}
              description={t('migrationOverview.inventoryDescription')}
            >
              {t('migrationOverview.databaseInventory')}
            </Header>
          }
          columnDefinitions={[
            {
              id: 'included',
              header: t('common.included'),
              cell: (item: InventoryRecord) => (
                <Toggle
                  checked={item.included !== false}
                  disabled
                  ariaLabel={t('common.includedInMigrationAriaLabel')}
                />
              ),
              width: 90,
            },
            {
              id: 'dbIdentifier',
              header: t('common.database'),
              cell: (item: InventoryRecord) => {
                const content = item.dbIdentifier;
                return item.included === false ? (
                  <span style={{ opacity: 0.45 }}>{content}</span>
                ) : (
                  content
                );
              },
              minWidth: 140,
            },
            {
              id: 'dbEngineVersion',
              header: t('migrationOverview.version'),
              cell: (item: InventoryRecord) => item.dbEngineVersion,
              width: 100,
            },
            {
              id: 'storageUsedGb',
              header: t('migrationOverview.storageGb'),
              cell: (item: InventoryRecord) =>
                item.storageUsedGb != null
                  ? item.storageUsedGb.toLocaleString()
                  : '—',
              width: 100,
            },
            {
              id: 'tableCount',
              header: t('migrationOverview.tables'),
              cell: (item: InventoryRecord) =>
                item.tableCount != null
                  ? item.tableCount.toLocaleString()
                  : '—',
              width: 80,
            },
            {
              id: 'assessmentStatus',
              header: t('migrationOverview.assessmentColumn'),
              cell: (item: InventoryRecord) => (
                <AssessmentStatusBadge status={item.assessmentStatus} />
              ),
              width: 110,
            },
            ...(assessmentComplete
              ? [
                  {
                    id: 'recTargetPlatform',
                    header: t('migrationOverview.target'),
                    cell: (item: InventoryRecord) => {
                      const label = recommendationTargetLabel(item);
                      if (!label) return '—';
                      // An unrecognised platform is shown as stored, but
                      // flagged: unmarked, it reads as just another normalized
                      // label and nobody asks why it is different.
                      if (isRecognisedRecommendationTarget(item)) return label;
                      return (
                        <span>
                          {label}{' '}
                          <Box
                            variant="small"
                            color="text-status-warning"
                            display="inline"
                          >
                            (unrecognised)
                          </Box>
                        </span>
                      );
                    },
                    width: 140,
                  },
                  {
                    id: 'recInstanceType',
                    header: t('migrationOverview.instance'),
                    cell: (item: InventoryRecord) =>
                      item.recInstanceType ?? '—',
                    width: 120,
                  },
                ]
              : []),
          ]}
          items={pagedRecords}
          loading={inventoryLoading}
          loadingText={t('migrationOverview.loadingInventory')}
          empty={
            <Box textAlign="center" color="inherit" padding="m">
              <SpaceBetween size="s" alignItems="center">
                <Box variant="p" color="inherit">
                  {t('migrationOverview.noInventoryYet')}
                </Box>
                <Box variant="p" color="inherit" fontSize="body-s">
                  {t('migrationOverview.uploadCsvPrompt')}
                </Box>
              </SpaceBetween>
            </Box>
          }
          pagination={
            hasInventory ? (
              <Pagination
                currentPageIndex={currentPage}
                pagesCount={totalPages}
                onChange={({ detail }) =>
                  setCurrentPage(detail.currentPageIndex)
                }
              />
            ) : undefined
          }
          variant="embedded"
        />

        {/* ── Statistics Chart ────────────────────────────────────────────── */}
        <Container
          header={
            <Header
              variant="h2"
              description={t('migrationOverview.assessmentOutcomesDescription')}
            >
              {t('migrationOverview.assessmentOutcomes')}
            </Header>
          }
        >
          {!hasInventory ? (
            <Box textAlign="center" color="text-body-secondary" padding="m">
              {t('migrationOverview.noDataAvailable')}
            </Box>
          ) : (
            <PieChart
              data={pieData}
              detailPopoverContent={(datum) => [
                {
                  key: t('pieChart.detailsValue'),
                  value: datum.value.toString(),
                },
                {
                  key: t('pieChart.detailsPercentage'),
                  value: `${Math.round((datum.value / records.length) * 100)}%`,
                },
              ]}
              segmentDescription={(datum) =>
                `${datum.value} (${Math.round((datum.value / records.length) * 100)}%)`
              }
              i18nStrings={{
                detailsValue: t('pieChart.detailsValue'),
                detailsPercentage: t('pieChart.detailsPercentage'),
                filterLabel: t('pieChart.filterLabel'),
                filterPlaceholder: t('pieChart.filterPlaceholder'),
                filterSelectedAriaLabel: t('pieChart.filterSelectedAriaLabel'),
                detailPopoverDismissAriaLabel: t(
                  'pieChart.detailPopoverDismissAriaLabel',
                ),
                legendAriaLabel: t('pieChart.legendAriaLabel'),
                chartAriaRoleDescription: t(
                  'pieChart.chartAriaRoleDescription',
                ),
                segmentAriaRoleDescription: t(
                  'pieChart.segmentAriaRoleDescription',
                ),
              }}
              ariaDescription={t('migrationOverview.pieChartAriaDescription')}
              ariaLabel={t('migrationOverview.pieChartAriaLabel')}
              size="medium"
              hideFilter
            />
          )}
        </Container>
      </ColumnLayout>

      {/* Reference for the UA1/AA1-style ids the Kanban board and the design
          doc's diagrams use. Collapsed by default — it answers a question, it
          is not a step. */}
      <ExecutionTaskGlossary />
    </SpaceBetween>
  );
};

// ─── Wrapper with providers ───────────────────────────────────────────────────

interface MigrationOverviewExtensionParams {
  /** BPMN execution instance ID — no task token at migration level */
  migrationId: string;
  /** Base URL of the engine API */
  engineUrl: string;
  /** Wave plan data from the shell (id, name, status per wave) */
  waves?: { id: string; name: string; status?: string }[];
  /** Navigate function from the shell for client-side routing */
  navigate: (path: string) => void;
}

const MigrationOverview: React.FC<{
  params: MigrationOverviewExtensionParams;
}> = ({ params }) => {
  const { migrationId, engineUrl } = params;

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
        <MigrationOverviewContent migrationId={migrationId} />
      </EngineDatabaseApiContext.TRPCProvider>
    </QueryClientProvider>
  );
};

export default MigrationOverview;
