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
  productLevel: string;
  edition: string;
  engineEdition: number;
  instanceName: string;
  hostName: string;
  isClustered: boolean;
  isHadrEnabled: boolean;
  databaseCount: number;
  databases: Array<{ name: string; state: string; sizeMb: number }>;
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
    ...api.collector.sqlServer.checkPermissions.queryOptions({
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
        {t('sqlServerCollector.permissionCheck.noConnection')}
      </Alert>
    );
  }

  if (permissionsQuery.isLoading) {
    return (
      <Box textAlign="center" padding={{ vertical: 'xxl' }}>
        <SpaceBetween size="m" alignItems="center">
          <Spinner size="large" />
          <Box variant="p">
            {t('sqlServerCollector.permissionCheck.checking')}
          </Box>
        </SpaceBetween>
      </Box>
    );
  }

  if (permissionsQuery.error) {
    return (
      <Alert
        type="error"
        header={t('sqlServerCollector.permissionCheck.errorHeader')}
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
            {t('sqlServerCollector.permissionCheck.environmentHeader')}
          </Header>
        }
      >
        <ColumnLayout columns={3}>
          <div>
            <Box variant="awsui-key-label">
              {t('sqlServerCollector.permissionCheck.version')}
            </Box>
            <div>{environment.version}</div>
          </div>
          <div>
            <Box variant="awsui-key-label">
              {t('sqlServerCollector.permissionCheck.edition')}
            </Box>
            <div>{environment.edition}</div>
          </div>
          <div>
            <Box variant="awsui-key-label">
              {t('sqlServerCollector.permissionCheck.productLevel')}
            </Box>
            <div>{environment.productLevel}</div>
          </div>
          <div>
            <Box variant="awsui-key-label">
              {t('sqlServerCollector.permissionCheck.instanceName')}
            </Box>
            <div>{environment.instanceName}</div>
          </div>
          <div>
            <Box variant="awsui-key-label">
              {t('sqlServerCollector.permissionCheck.hostName')}
            </Box>
            <div>{environment.hostName}</div>
          </div>
          <div>
            <Box variant="awsui-key-label">
              {t('sqlServerCollector.permissionCheck.clustered')}
            </Box>
            <div>
              {environment.isClustered ? t('common.yes') : t('common.no')}
            </div>
          </div>
          <div>
            <Box variant="awsui-key-label">
              {t('sqlServerCollector.permissionCheck.alwaysOn')}
            </Box>
            <div>
              {environment.isHadrEnabled ? t('common.yes') : t('common.no')}
            </div>
          </div>
          <div>
            <Box variant="awsui-key-label">
              {t('sqlServerCollector.permissionCheck.databaseCount')}
            </Box>
            <div>{environment.databaseCount}</div>
          </div>
          {environment.databases.length > 0 && (
            <div>
              <Box variant="awsui-key-label">
                {t('sqlServerCollector.permissionCheck.databases')}
              </Box>
              <div>{environment.databases.map((d) => d.name).join(', ')}</div>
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
            {t('sqlServerCollector.permissionCheck.permissionsHeader')}
          </Header>
        }
        columnDefinitions={[
          {
            id: 'view',
            header: t('sqlServerCollector.permissionCheck.viewColumn'),
            cell: (item: PermissionEntry) => item.view,
          },
          {
            id: 'purpose',
            header: t('sqlServerCollector.permissionCheck.purposeColumn'),
            cell: (item: PermissionEntry) => item.purpose,
          },
          {
            id: 'required',
            header: t('sqlServerCollector.permissionCheck.requiredColumn'),
            cell: (item: PermissionEntry) =>
              item.required ? (
                <StatusIndicator type="info">{t('common.yes')}</StatusIndicator>
              ) : (
                t('common.no')
              ),
          },
          {
            id: 'status',
            header: t('sqlServerCollector.permissionCheck.statusColumn'),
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
          {t('sqlServerCollector.permissionCheck.optionalMissing', {
            count: optionalMissing.length,
          })}
        </Alert>
      )}
      {allRequiredGranted && optionalMissing.length === 0 && (
        <Alert type="success">
          {t('sqlServerCollector.permissionCheck.allGranted')}
        </Alert>
      )}
      {!allRequiredGranted && (
        <Alert
          type="error"
          header={t('sqlServerCollector.permissionCheck.requiredMissing')}
        >
          {t('sqlServerCollector.permissionCheck.requiredMissingMessage', {
            count: requiredMissing.length,
          })}
        </Alert>
      )}
    </SpaceBetween>
  );
};

export default PermissionCheckStep;
