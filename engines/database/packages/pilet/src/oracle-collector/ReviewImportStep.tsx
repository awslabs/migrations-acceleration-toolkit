/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table from '@cloudscape-design/components/table';
import Header from '@cloudscape-design/components/header';
import Alert from '@cloudscape-design/components/alert';
import Button from '@cloudscape-design/components/button';
import Box from '@cloudscape-design/components/box';
import Container from '@cloudscape-design/components/container';
import Select from '@cloudscape-design/components/select';
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import {
  AWS_REGIONS,
  parseCsv,
  type CollectionCsv,
  type CsvRow,
  type RegionOption,
} from '../collector-csv';
import UploadResultAlerts from '../UploadResultAlerts';

// ─── Component ────────────────────────────────────────────────────────────────

export interface ReviewImportStepProps {
  engineUrl: string;
  collectionToken: string | null;
  collectedCsv: CollectionCsv | null;
  collectedCsvError: string | null;
  clusterNameEdits: Record<string, string>;
  targetRegion: RegionOption;
  importCompleted: boolean;
  importError: string | null;
  /** Rows the import left out, with why; the rest were imported. */
  importWarnings?: string[] | null;
  onCollectedCsvLoaded: (collectedCsv: CollectionCsv) => void;
  onCollectedCsvError: (message: string) => void;
  onClusterNameChange: (dbIdentifier: string, clusterName: string) => void;
  onTargetRegionChange: (targetRegion: RegionOption) => void;
  onCollectAgain: () => void;
}

/**
 * Final collector step. The import itself is owned by the wizard so that its
 * footer button is the single action that imports the collected records and
 * then finishes — this step only renders the review UI and reports the
 * downloaded CSV and the user's edits upwards.
 */
const ReviewImportStep: React.FC<ReviewImportStepProps> = ({
  engineUrl,
  collectionToken,
  collectedCsv,
  collectedCsvError,
  clusterNameEdits,
  targetRegion,
  importCompleted,
  importError,
  importWarnings,
  onCollectedCsvLoaded,
  onCollectedCsvError,
  onClusterNameChange,
  onTargetRegionChange,
  onCollectAgain,
}) => {
  const { t } = useTranslation('engine-database');

  const csvUrl = collectionToken
    ? `${engineUrl}/api/downloads/oracle-collection/${collectionToken}/collection.csv`
    : null;

  // Fetch CSV data on mount
  useEffect(() => {
    if (!csvUrl || collectedCsv || collectedCsvError) return;

    fetch(csvUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then((content) => {
        onCollectedCsvLoaded(parseCsv(content));
      })
      .catch((err) => {
        onCollectedCsvError(err instanceof Error ? err.message : String(err));
      });
  }, [
    csvUrl,
    collectedCsv,
    collectedCsvError,
    onCollectedCsvLoaded,
    onCollectedCsvError,
  ]);

  // ─── Completion screen ────────────────────────────────────────────────────

  if (importCompleted) {
    return (
      <SpaceBetween size="l">
        <Alert
          type="success"
          header={t('oracleCollector.review.importSuccess')}
        >
          {t('oracleCollector.review.importSuccessMessage')}
        </Alert>
        <UploadResultAlerts warnings={importWarnings} />
        <SpaceBetween direction="horizontal" size="xs">
          <Button onClick={onCollectAgain}>
            {t('oracleCollector.review.collectAgain')}
          </Button>
          {csvUrl && (
            <Button
              iconName="download"
              variant="normal"
              onClick={() => {
                window.open(csvUrl);
              }}
            >
              {t('oracleCollector.review.downloadCsv')}
            </Button>
          )}
        </SpaceBetween>
      </SpaceBetween>
    );
  }

  // ─── Loading / Error states ───────────────────────────────────────────────

  if (collectedCsvError) {
    return (
      <Alert type="error" header={t('oracleCollector.review.loadError')}>
        {collectedCsvError}
      </Alert>
    );
  }

  if (!csvUrl) {
    return <Alert type="warning">{t('oracleCollector.review.noData')}</Alert>;
  }

  if (!collectedCsv) {
    return (
      <Box textAlign="center" padding={{ vertical: 'xxl' }}>
        <StatusIndicator type="loading">
          {t('oracleCollector.review.loadingData')}
        </StatusIndicator>
      </Box>
    );
  }

  if (collectedCsv.rows.length === 0) {
    return <Alert type="warning">{t('oracleCollector.review.noData')}</Alert>;
  }

  // ─── Review UI ────────────────────────────────────────────────────────────

  const totalCount = collectedCsv.rows.length;

  return (
    <SpaceBetween size="l">
      <Table
        header={
          <Header variant="h3" counter={`(${totalCount})`}>
            {t('oracleCollector.review.collectedDataHeader')}
          </Header>
        }
        columnDefinitions={[
          {
            id: 'clusterName',
            header: t('oracleCollector.review.clusterNameColumn'),
            cell: (item: CsvRow) => (
              <Input
                value={
                  clusterNameEdits[item.dbIdentifier] ?? item.clusterName ?? ''
                }
                onChange={({ detail }) =>
                  onClusterNameChange(item.dbIdentifier, detail.value)
                }
              />
            ),
          },
          {
            id: 'dbIdentifier',
            header: t('oracleCollector.review.dbIdentifierColumn'),
            cell: (item: CsvRow) => item.dbIdentifier || '-',
          },
          {
            id: 'dbEngineVersion',
            header: t('oracleCollector.review.versionColumn'),
            cell: (item: CsvRow) => item.dbEngineVersion || '-',
          },
          {
            id: 'dbEngineEdition',
            header: t('oracleCollector.review.editionColumn'),
            cell: (item: CsvRow) => item.dbEngineEdition || '-',
          },
        ]}
        items={collectedCsv.rows}
        variant="embedded"
      />

      <Alert type="info">{t('oracleCollector.review.clusterNameTip')}</Alert>

      <Container
        header={
          <Header variant="h3">
            {t('oracleCollector.review.importSettingsHeader')}
          </Header>
        }
      >
        <SpaceBetween size="m">
          <FormField label={t('oracleCollector.review.targetRegionLabel')}>
            <Select
              selectedOption={targetRegion}
              onChange={({ detail }) =>
                onTargetRegionChange(detail.selectedOption as RegionOption)
              }
              options={AWS_REGIONS}
              placeholder={t('oracleCollector.review.selectRegion')}
            />
          </FormField>

          <Container>
            <ColumnLayout columns={2}>
              <div>
                <Box variant="awsui-key-label">
                  {t('oracleCollector.review.totalRecords')}
                </Box>
                <div>{totalCount}</div>
              </div>
              <div>
                <Box variant="awsui-key-label">
                  {t('oracleCollector.review.targetRegion')}
                </Box>
                <div>{targetRegion?.label || '-'}</div>
              </div>
            </ColumnLayout>
          </Container>
        </SpaceBetween>
      </Container>

      {importError && (
        <Alert type="error" header={t('oracleCollector.review.importError')}>
          {importError}
        </Alert>
      )}

      <Alert type="info">{t('oracleCollector.review.importInfo')}</Alert>
    </SpaceBetween>
  );
};

export default ReviewImportStep;
