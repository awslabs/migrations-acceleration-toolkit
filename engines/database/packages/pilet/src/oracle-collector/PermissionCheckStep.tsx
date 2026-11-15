/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table from '@cloudscape-design/components/table';
import Header from '@cloudscape-design/components/header';
import Alert from '@cloudscape-design/components/alert';
import Container from '@cloudscape-design/components/container';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Spinner from '@cloudscape-design/components/spinner';
import Box from '@cloudscape-design/components/box';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import { useEngineDatabaseApi } from '../api-client';

interface EnvironmentInfo {
  version: string;
  instanceName: string;
  hostName: string;
  databaseName: string;
  isCdb: boolean;
  isRac: boolean;
  nodeCount: number;
  hasAwr: boolean;
  awrRetentionDays: number | null;
  pdbs: Array<{ name: string; conId: number; openMode: string }>;
}

interface PermissionEntry {
  view: string;
  purpose: string;
  required: boolean;
  granted: boolean;
}

export interface PermissionCheckStepProps {
  connectionId: string | null;
  onPermissionsChecked: (
    environment: EnvironmentInfo,
    permissions: PermissionEntry[],
    allRequiredGranted: boolean,
  ) => void;
}

const PermissionCheckStep: React.FC<PermissionCheckStepProps> = ({
  connectionId,
  onPermissionsChecked,
}) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const notifiedRef = useRef(false);

  const permissionsQuery = useQuery({
    ...api.collector.oracle.checkPermissions.queryOptions({
      connectionId: connectionId!,
    }),
    enabled: !!connectionId,
  });

  useEffect(() => {
    if (permissionsQuery.data && !notifiedRef.current) {
      notifiedRef.current = true;
      onPermissionsChecked(
        permissionsQuery.data.environment,
        permissionsQuery.data.permissions,
        permissionsQuery.data.allRequiredGranted,
      );
    }
  }, [permissionsQuery.data, onPermissionsChecked]);

  if (!connectionId) {
    return (
      <Alert type="warning">
        {t('oracleCollector.permissionCheck.noConnection')}
      </Alert>
    );
  }

  if (permissionsQuery.isLoading) {
    return (
      <Box textAlign="center" padding={{ vertical: 'xxl' }}>
        <SpaceBetween size="m" alignItems="center">
          <Spinner size="large" />
          <Box variant="p">{t('oracleCollector.permissionCheck.checking')}</Box>
        </SpaceBetween>
      </Box>
    );
  }

  if (permissionsQuery.error) {
    return (
      <Alert
        type="error"
        header={t('oracleCollector.permissionCheck.errorHeader')}
      >
        {permissionsQuery.error.message}
      </Alert>
    );
  }

  const data = permissionsQuery.data;
  if (!data) return null;

  const { environment, permissions, allRequiredGranted } = data;
  const grantedCount = permissions.filter(
    (p: PermissionEntry) => p.granted,
  ).length;
  const requiredMissing = permissions.filter(
    (p: PermissionEntry) => p.required && !p.granted,
  );
  const optionalMissing = permissions.filter(
    (p: PermissionEntry) => !p.required && !p.granted,
  );

  return (
    <SpaceBetween size="l">
      <Container
        header={
          <Header variant="h3">
            {t('oracleCollector.permissionCheck.environmentHeader')}
          </Header>
        }
      >
        <ColumnLayout columns={3}>
          <div>
            <Box variant="awsui-key-label">
              {t('oracleCollector.permissionCheck.version')}
            </Box>
            <div>{environment.version}</div>
          </div>
          <div>
            <Box variant="awsui-key-label">
              {t('oracleCollector.permissionCheck.instanceName')}
            </Box>
            <div>{environment.instanceName}</div>
          </div>
          <div>
            <Box variant="awsui-key-label">
              {t('oracleCollector.permissionCheck.hostName')}
            </Box>
            <div>{environment.hostName}</div>
          </div>
          <div>
            <Box variant="awsui-key-label">
              {t('oracleCollector.permissionCheck.databaseName')}
            </Box>
            <div>{environment.databaseName}</div>
          </div>
          <div>
            <Box variant="awsui-key-label">
              {t('oracleCollector.permissionCheck.cdb')}
            </Box>
            <div>{environment.isCdb ? t('common.yes') : t('common.no')}</div>
          </div>
          <div>
            <Box variant="awsui-key-label">
              {t('oracleCollector.permissionCheck.rac')}
            </Box>
            <div>
              {environment.isRac
                ? `${t('common.yes')} (${environment.nodeCount} nodes)`
                : t('common.no')}
            </div>
          </div>
          <div>
            <Box variant="awsui-key-label">
              {t('oracleCollector.permissionCheck.awr')}
            </Box>
            <div>
              {environment.hasAwr
                ? `${t('common.yes')} (${environment.awrRetentionDays} days)`
                : t('common.no')}
            </div>
          </div>
          {environment.pdbs.length > 0 && (
            <div>
              <Box variant="awsui-key-label">
                {t('oracleCollector.permissionCheck.pdbs')}
              </Box>
              <div>{environment.pdbs.map((p) => p.name).join(', ')}</div>
            </div>
          )}
        </ColumnLayout>
      </Container>

      <Table
        header={
          <Header
            variant="h3"
            counter={`(${grantedCount}/${permissions.length})`}
          >
            {t('oracleCollector.permissionCheck.permissionsHeader')}
          </Header>
        }
        columnDefinitions={[
          {
            id: 'view',
            header: t('oracleCollector.permissionCheck.viewColumn'),
            cell: (item: PermissionEntry) => item.view,
          },
          {
            id: 'required',
            header: t('oracleCollector.permissionCheck.requiredColumn'),
            cell: (item: PermissionEntry) =>
              item.required ? (
                <StatusIndicator type="info">{t('common.yes')}</StatusIndicator>
              ) : (
                t('common.no')
              ),
          },
          {
            id: 'status',
            header: t('oracleCollector.permissionCheck.statusColumn'),
            cell: (item: PermissionEntry) =>
              item.granted ? (
                <StatusIndicator type="success">Granted</StatusIndicator>
              ) : (
                <StatusIndicator type={item.required ? 'error' : 'warning'}>
                  Not granted
                </StatusIndicator>
              ),
          },
        ]}
        items={permissions}
        variant="embedded"
      />

      {allRequiredGranted && optionalMissing.length > 0 && (
        <Alert type="warning">
          {t('oracleCollector.permissionCheck.optionalMissing', {
            count: optionalMissing.length,
          })}
        </Alert>
      )}
      {allRequiredGranted && optionalMissing.length === 0 && (
        <Alert type="success">
          {t('oracleCollector.permissionCheck.allGranted')}
        </Alert>
      )}
      {!allRequiredGranted && (
        <Alert
          type="error"
          header={t('oracleCollector.permissionCheck.requiredMissing')}
        >
          {t('oracleCollector.permissionCheck.requiredMissingMessage', {
            count: requiredMissing.length,
          })}
        </Alert>
      )}
    </SpaceBetween>
  );
};

export default PermissionCheckStep;
