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
import RadioGroup from '@cloudscape-design/components/radio-group';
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
  connectType: 'SID' | 'SERVICE_NAME';
  connectValue: string;
  username: string;
  password: string;
  oracleVersion: '11g' | '12c+';
  skipPdbDiscovery: boolean;
  connectionId: string | null;
  connectionTested: boolean;
  navigationAttempted: boolean;
  onConnectionInfoChange: (info: {
    host?: string;
    port?: number;
    connectType?: 'SID' | 'SERVICE_NAME';
    connectValue?: string;
    username?: string;
    password?: string;
  }) => void;
  onConnectionCreated: (connectionId: string) => void;
  onConnectionTested: (success: boolean) => void;
  onVersionChange: (version: '11g' | '12c+') => void;
  onSkipPdbChange: (skip: boolean) => void;
}

const ConnectionStep: React.FC<ConnectionStepProps> = ({
  host,
  port,
  connectType,
  connectValue,
  username,
  password,
  oracleVersion,
  skipPdbDiscovery,
  connectionId,
  connectionTested,
  navigationAttempted,
  onConnectionInfoChange,
  onConnectionCreated,
  onConnectionTested,
  onVersionChange,
  onSkipPdbChange,
}) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();

  const [testResult, setTestResult] = useState<'success' | 'failure' | null>(
    null,
  );
  const [testError, setTestError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const createMutation = useMutation(
    api.collector.oracle.createConnection.mutationOptions({}),
  );

  const updateMutation = useMutation(
    api.collector.oracle.updateConnection.mutationOptions({}),
  );

  const testMutation = useMutation(
    api.collector.oracle.testConnection.mutationOptions({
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
          name: `${host}/${connectValue}`,
          host,
          port,
          connectType,
          connectValue,
          username,
          password,
          oracleVersion,
          skipPdbDiscovery,
        });
        connId = connection.id;
        onConnectionCreated(connId);
      } else {
        // Connection already created — sync the latest form values before
        // testing, so edits to host/port/credentials after the first test
        // actually take effect instead of re-testing the stale config.
        await updateMutation.mutateAsync({
          id: connId,
          name: `${host}/${connectValue}`,
          host,
          port,
          connectType,
          connectValue,
          username,
          password,
          oracleVersion,
          skipPdbDiscovery,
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
    connectType,
    connectValue,
    username,
    password,
    oracleVersion,
    skipPdbDiscovery,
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
            {t('oracleCollector.connection.detailsHeader')}
          </Header>
        }
      >
        <SpaceBetween size="m">
          <ColumnLayout columns={2}>
            <FormField label={t('oracleCollector.userSetup.hostLabel')}>
              <Input
                value={host}
                onChange={({ detail }) =>
                  onConnectionInfoChange({ host: detail.value })
                }
              />
            </FormField>
            <FormField label={t('oracleCollector.userSetup.portLabel')}>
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
          <FormField label={t('oracleCollector.userSetup.connectMethodLabel')}>
            <RadioGroup
              value={connectType}
              onChange={({ detail }) =>
                onConnectionInfoChange({
                  connectType: detail.value as 'SID' | 'SERVICE_NAME',
                })
              }
              items={[
                {
                  value: 'SERVICE_NAME',
                  label: t('oracleCollector.userSetup.serviceName'),
                },
                { value: 'SID', label: t('oracleCollector.userSetup.sid') },
              ]}
            />
          </FormField>
          <FormField
            label={
              connectType === 'SERVICE_NAME'
                ? t('oracleCollector.userSetup.serviceNameLabel')
                : t('oracleCollector.userSetup.sidLabel')
            }
          >
            <Input
              value={connectValue}
              onChange={({ detail }) =>
                onConnectionInfoChange({ connectValue: detail.value })
              }
            />
          </FormField>
        </SpaceBetween>
      </Container>

      <Container
        header={
          <Header variant="h3">
            {t('oracleCollector.connection.configHeader')}
          </Header>
        }
      >
        <SpaceBetween size="m">
          <FormField label={t('oracleCollector.connection.oracleVersionLabel')}>
            <RadioGroup
              value={oracleVersion}
              onChange={({ detail }) =>
                onVersionChange(detail.value as '11g' | '12c+')
              }
              items={[
                {
                  value: '12c+',
                  label: t('oracleCollector.connection.version12c'),
                },
                {
                  value: '11g',
                  label: t('oracleCollector.connection.version11g'),
                },
              ]}
            />
          </FormField>
          <ColumnLayout columns={2}>
            <FormField label={t('oracleCollector.connection.usernameLabel')}>
              <Input
                value={username}
                onChange={({ detail }) =>
                  onConnectionInfoChange({ username: detail.value })
                }
              />
            </FormField>
            <FormField label={t('oracleCollector.connection.passwordLabel')}>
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
            checked={skipPdbDiscovery}
            onChange={({ detail }) => onSkipPdbChange(detail.checked)}
          >
            {t('oracleCollector.connection.skipPdbDiscovery')}
          </Checkbox>
        </SpaceBetween>
      </Container>

      <SpaceBetween size="m">
        <Box float="right">
          <Button
            variant="primary"
            onClick={handleTestConnection}
            loading={testing}
            disabled={!host || !connectValue || !username || !password}
          >
            {t('oracleCollector.connection.testConnection')}
          </Button>
        </Box>

        {testResult === 'success' && (
          <Alert type="success">
            {t('oracleCollector.connection.testSuccess')}
          </Alert>
        )}
        {testResult === 'failure' && (
          <Alert
            type="error"
            header={t('oracleCollector.connection.testFailed')}
          >
            {testError || t('oracleCollector.connection.testFailedGeneric')}
          </Alert>
        )}
      </SpaceBetween>

      {connectionTested && (
        <Alert type="success">
          {t('oracleCollector.connection.setupCompleteSuccess')}
        </Alert>
      )}

      {!connectionTested && navigationAttempted && (
        <Alert type="error">
          {t('oracleCollector.connection.setupIncompleteError')}
        </Alert>
      )}

      {!connectionTested && !navigationAttempted && (
        <Alert type="info">
          {t('oracleCollector.connection.setupIncompleteHint')}
        </Alert>
      )}
    </SpaceBetween>
  );
};

export default ConnectionStep;
