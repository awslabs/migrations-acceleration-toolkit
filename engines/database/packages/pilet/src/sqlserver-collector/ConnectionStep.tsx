/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import SpaceBetween from '@cloudscape-design/components/space-between';
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import Checkbox from '@cloudscape-design/components/checkbox';
import Button from '@cloudscape-design/components/button';
import Alert from '@cloudscape-design/components/alert';
import Container from '@cloudscape-design/components/container';
import Header from '@cloudscape-design/components/header';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Box from '@cloudscape-design/components/box';
import { useEngineDatabaseApi } from '../api-client';

export interface ConnectionStepProps {
  host: string;
  port: number;
  instanceName: string;
  username: string;
  password: string;
  encrypt: boolean;
  trustServerCertificate: boolean;
  connectionId: string | null;
  connectionTested: boolean;
  navigationAttempted: boolean;
  onConnectionInfoChange: (info: {
    host?: string;
    port?: number;
    instanceName?: string;
    username?: string;
    password?: string;
  }) => void;
  onConnectionCreated: (connectionId: string) => void;
  onConnectionTested: (success: boolean) => void;
  onEncryptChange: (encrypt: boolean) => void;
  onTrustServerCertificateChange: (trust: boolean) => void;
}

const ConnectionStep: React.FC<ConnectionStepProps> = ({
  host,
  port,
  instanceName,
  username,
  password,
  encrypt,
  trustServerCertificate,
  connectionId,
  connectionTested,
  navigationAttempted,
  onConnectionInfoChange,
  onConnectionCreated,
  onConnectionTested,
  onEncryptChange,
  onTrustServerCertificateChange,
}) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();

  const [testResult, setTestResult] = useState<'success' | 'failure' | null>(
    null,
  );
  const [testError, setTestError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const createMutation = useMutation(
    api.collector.sqlServer.createConnection.mutationOptions({}),
  );

  const updateMutation = useMutation(
    api.collector.sqlServer.updateConnection.mutationOptions({}),
  );

  const testMutation = useMutation(
    api.collector.sqlServer.testConnection.mutationOptions({
      onSuccess: (data) => {
        const success = data.lastTestStatus === 'success';
        setTestResult(success ? 'success' : 'failure');
        setTestError(success ? null : (data.lastTestError ?? null));
        setTesting(false);
        onConnectionTested(success);
      },
      onError: (error) => {
        setTestResult('failure');
        setTestError(error.message);
        setTesting(false);
        onConnectionTested(false);
      },
    }),
  );

  const handleTestConnection = useCallback(async () => {
    setTesting(true);
    setTestResult(null);
    setTestError(null);

    try {
      let connId = connectionId;

      if (!connId) {
        const connection = await createMutation.mutateAsync({
          name: instanceName ? `${host}\\${instanceName}` : `${host}:${port}`,
          host,
          port,
          instanceName: instanceName || undefined,
          username,
          password,
          encrypt,
          trustServerCertificate,
        });
        connId = connection.id;
        onConnectionCreated(connId);
      } else {
        // Connection already created — sync the latest form values before
        // testing, so edits to host/port/credentials after the first test
        // actually take effect instead of re-testing the stale config.
        await updateMutation.mutateAsync({
          id: connId,
          name: instanceName ? `${host}\\${instanceName}` : `${host}:${port}`,
          host,
          port,
          instanceName: instanceName || undefined,
          username,
          password,
          encrypt,
          trustServerCertificate,
        });
      }

      testMutation.mutate({ id: connId });
    } catch (error: unknown) {
      setTestResult('failure');
      setTestError(
        error instanceof Error ? error.message : 'Connection creation failed',
      );
      setTesting(false);
      onConnectionTested(false);
    }
  }, [
    connectionId,
    host,
    port,
    instanceName,
    username,
    password,
    encrypt,
    trustServerCertificate,
    createMutation,
    updateMutation,
    testMutation,
    onConnectionCreated,
    onConnectionTested,
  ]);

  return (
    <SpaceBetween size="l">
      <Container
        header={
          <Header variant="h3">
            {t('sqlServerCollector.connection.detailsHeader')}
          </Header>
        }
      >
        <SpaceBetween size="m">
          <ColumnLayout columns={2}>
            <FormField label={t('sqlServerCollector.userSetup.hostLabel')}>
              <Input
                value={host}
                onChange={({ detail }) =>
                  onConnectionInfoChange({ host: detail.value })
                }
              />
            </FormField>
            <FormField label={t('sqlServerCollector.userSetup.portLabel')}>
              <Input
                value={String(port)}
                onChange={({ detail }) => {
                  const parsed = parseInt(detail.value, 10);
                  if (!isNaN(parsed)) {
                    onConnectionInfoChange({ port: parsed });
                  }
                }}
                inputMode="numeric"
              />
            </FormField>
          </ColumnLayout>
          <FormField label={t('sqlServerCollector.userSetup.instanceLabel')}>
            <Input
              value={instanceName}
              onChange={({ detail }) =>
                onConnectionInfoChange({ instanceName: detail.value })
              }
              placeholder="MSSQLSERVER"
            />
          </FormField>
        </SpaceBetween>
      </Container>

      <Container
        header={
          <Header variant="h3">
            {t('sqlServerCollector.connection.configHeader')}
          </Header>
        }
      >
        <SpaceBetween size="m">
          <ColumnLayout columns={2}>
            <FormField label={t('sqlServerCollector.connection.usernameLabel')}>
              <Input
                value={username}
                onChange={({ detail }) =>
                  onConnectionInfoChange({ username: detail.value })
                }
              />
            </FormField>
            <FormField label={t('sqlServerCollector.connection.passwordLabel')}>
              <Input
                value={password}
                onChange={({ detail }) =>
                  onConnectionInfoChange({ password: detail.value })
                }
                type="password"
              />
            </FormField>
          </ColumnLayout>
          <Checkbox
            checked={encrypt}
            onChange={({ detail }) => onEncryptChange(detail.checked)}
          >
            {t('sqlServerCollector.connection.encrypt')}
          </Checkbox>
          <Checkbox
            checked={trustServerCertificate}
            onChange={({ detail }) =>
              onTrustServerCertificateChange(detail.checked)
            }
          >
            {t('sqlServerCollector.connection.trustServerCertificate')}
          </Checkbox>
        </SpaceBetween>
      </Container>

      <SpaceBetween size="m">
        <Box float="right">
          <Button
            variant="primary"
            onClick={handleTestConnection}
            loading={testing}
            disabled={!host || !username || !password}
          >
            {t('sqlServerCollector.connection.testConnection')}
          </Button>
        </Box>

        {testResult === 'success' && (
          <Alert type="success">
            {t('sqlServerCollector.connection.testSuccess')}
          </Alert>
        )}
        {testResult === 'failure' && (
          <Alert
            type="error"
            header={t('sqlServerCollector.connection.testFailed')}
          >
            {testError || t('sqlServerCollector.connection.testFailedGeneric')}
          </Alert>
        )}
      </SpaceBetween>

      {connectionTested && (
        <Alert type="success">
          {t('sqlServerCollector.connection.setupCompleteSuccess')}
        </Alert>
      )}

      {!connectionTested && navigationAttempted && (
        <Alert type="error">
          {t('sqlServerCollector.connection.setupIncompleteError')}
        </Alert>
      )}

      {!connectionTested && !navigationAttempted && (
        <Alert type="info">
          {t('sqlServerCollector.connection.setupIncompleteHint')}
        </Alert>
      )}
    </SpaceBetween>
  );
};

export default ConnectionStep;
