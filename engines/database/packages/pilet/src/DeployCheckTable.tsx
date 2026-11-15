/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';
import type { IDeployCheckRow } from '@mat/engine-database-api';

const STEP_KEY: Record<NonNullable<IDeployCheckRow['failedStep']>, string> = {
  account: 'account',
  'assume-role': 'assumeRole',
  stack: 'stack',
  outputs: 'outputs',
  'source-secret': 'sourceSecret',
};

/**
 * Each database's deployment as MAT reads it (06 D-4 (i), Stage 3-3 / 3-5):
 * whether MAT gets into its Target account, finds its RDS stack and endpoint,
 * and finds its Source DB secret filled in. Read when the page opens and on
 * "Check deployment", so the operator can deploy, check, and fix before
 * anything is stopped. A problem does not block Proceed.
 */
export const DeployCheckTable: React.FC<{
  rows: IDeployCheckRow[];
  loading: boolean;
  error?: string;
  onCheck: () => void;
}> = ({ rows, loading, error, onCheck }) => {
  const { t, i18n } = useTranslation('engine-database');
  const checkedAt = rows[0]?.checkedAt;
  const problems = rows.filter((row) => row.result === 'problem').length;

  return (
    <SpaceBetween size="s">
      {error && (
        <Alert type="error" header={t('deployInfrastructure.check.failed')}>
          {error}
        </Alert>
      )}
      {problems > 0 && (
        <Alert
          type="warning"
          header={t('deployInfrastructure.check.problemsHeader', {
            count: problems,
          })}
        >
          {t('deployInfrastructure.check.problemsBody')}
        </Alert>
      )}
      <Table
        variant="container"
        wrapLines
        loading={loading && rows.length === 0}
        loadingText={t('common.loading')}
        items={rows}
        trackBy="dbIdentifier"
        header={
          <Header
            variant="h2"
            description={
              checkedAt
                ? t('deployInfrastructure.check.checkedAt', {
                    time: new Date(checkedAt).toLocaleString(i18n.language),
                  })
                : t('deployInfrastructure.check.description')
            }
            actions={
              <Button iconName="refresh" loading={loading} onClick={onCheck}>
                {t('deployInfrastructure.check.button')}
              </Button>
            }
          >
            {t('deployInfrastructure.check.header')}
          </Header>
        }
        columnDefinitions={[
          {
            id: 'database',
            header: t('common.database'),
            isRowHeader: true,
            cell: (row) => row.dbIdentifier,
          },
          {
            id: 'account',
            header: t('deployInfrastructure.check.column.account'),
            cell: (row) =>
              row.mode === 'dba' ? (
                <Box color="text-status-inactive">
                  {t('deployInfrastructure.check.dbaMode')}
                </Box>
              ) : (
                (row.targetAwsAccountId ?? '-')
              ),
          },
          {
            id: 'stack',
            header: t('deployInfrastructure.check.column.stack'),
            cell: (row) => (
              <SpaceBetween size="xxs">
                <Box>{row.stackName}</Box>
                {row.region && (
                  <Box variant="small" color="text-body-secondary">
                    {row.region}
                  </Box>
                )}
              </SpaceBetween>
            ),
          },
          {
            id: 'result',
            header: t('deployInfrastructure.check.column.result'),
            minWidth: 220,
            cell: (row) => {
              if (row.result === 'not-checked') {
                return (
                  <StatusIndicator type="stopped">
                    {t('deployInfrastructure.check.result.notChecked')}
                  </StatusIndicator>
                );
              }
              if (row.result === 'ready') {
                return (
                  <StatusIndicator type="success">
                    {t('deployInfrastructure.check.result.ready')}
                  </StatusIndicator>
                );
              }
              return (
                <SpaceBetween size="xxs">
                  <StatusIndicator type="error">
                    {row.failedStep
                      ? t(
                          `deployInfrastructure.check.step.${STEP_KEY[row.failedStep]}`,
                        )
                      : t('deployInfrastructure.check.result.problem')}
                  </StatusIndicator>
                  {row.message && <Box variant="small">{row.message}</Box>}
                </SpaceBetween>
              );
            },
          },
          {
            id: 'endpoint',
            header: t('deployInfrastructure.check.column.endpoint'),
            cell: (row) =>
              row.endpoint
                ? `${row.endpoint.host}:${row.endpoint.port}/${row.endpoint.serviceName}`
                : '-',
          },
          {
            id: 'sourceSecret',
            header: t('deployInfrastructure.check.column.sourceSecret'),
            minWidth: 200,
            cell: (row) =>
              row.sourceSecret ? (
                <SpaceBetween size="xxs">
                  <StatusIndicator
                    type={
                      row.sourceSecret.state === 'populated'
                        ? 'success'
                        : 'warning'
                    }
                  >
                    {t(
                      `deployInfrastructure.check.secret.${row.sourceSecret.state}`,
                    )}
                  </StatusIndicator>
                  <Box variant="small" color="text-body-secondary">
                    {row.sourceSecret.name}
                  </Box>
                </SpaceBetween>
              ) : (
                '-'
              ),
          },
        ]}
      />
    </SpaceBetween>
  );
};
