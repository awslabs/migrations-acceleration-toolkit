/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation } from '@tanstack/react-query';
import SpaceBetween from '@cloudscape-design/components/space-between';
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import RadioGroup from '@cloudscape-design/components/radio-group';
import Button from '@cloudscape-design/components/button';
import Alert from '@cloudscape-design/components/alert';
import Container from '@cloudscape-design/components/container';
import Header from '@cloudscape-design/components/header';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Box from '@cloudscape-design/components/box';
import { useEngineDatabaseApi } from '../api-client';

export interface UserSetupStepProps {
  host: string;
  port: number;
  instanceName: string;
  username: string;
  password: string;
  userSetupCompleted: boolean;
  navigationAttempted: boolean;
  onConnectionInfoChange: (info: {
    host?: string;
    port?: number;
    instanceName?: string;
    username?: string;
    password?: string;
  }) => void;
  onUserSetupCompleted: () => void;
}

interface ProvisionResult {
  success: boolean;
  username: string;
  errors: Array<{ code: string; message: string; statement?: string }>;
}

const UserSetupStep: React.FC<UserSetupStepProps> = ({
  host,
  port,
  instanceName,
  username,
  password,
  userSetupCompleted,
  navigationAttempted,
  onConnectionInfoChange,
  onUserSetupCompleted,
}) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();

  const [creationMethod, setCreationMethod] = useState<'script' | 'automatic'>(
    'script',
  );
  const [generatedScript, setGeneratedScript] = useState<string | null>(null);
  const [scriptCopied, setScriptCopied] = useState(false);
  const [adminUsername, setAdminUsername] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [provisionResult, setProvisionResult] =
    useState<ProvisionResult | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const scriptQuery = useQuery({
    ...api.collector.sqlServer.generateUserScript.queryOptions({
      username: username || 'mat_collector',
      password,
    }),
    enabled: false,
  });

  const hasCommonFieldErrors = !host || !port || !username || !password;

  const handleGenerateScript = useCallback(async () => {
    setSubmitted(true);
    if (hasCommonFieldErrors) return;
    const result = await scriptQuery.refetch();
    if (result.data) {
      setGeneratedScript(result.data.script);
      onUserSetupCompleted();
    }
  }, [scriptQuery, hasCommonFieldErrors, onUserSetupCompleted]);

  const handleCopyScript = useCallback(() => {
    if (generatedScript) {
      navigator.clipboard.writeText(generatedScript);
      setScriptCopied(true);
      setTimeout(() => setScriptCopied(false), 2000);
    }
  }, [generatedScript]);

  const provisionMutation = useMutation(
    api.collector.sqlServer.provisionUser.mutationOptions({
      onSuccess: (data) => {
        setProvisionResult(data);
        if (data.success) {
          onUserSetupCompleted();
        }
      },
    }),
  );

  const handleProvision = useCallback(() => {
    setSubmitted(true);
    if (hasCommonFieldErrors || !adminUsername || !adminPassword) return;
    provisionMutation.mutate({
      adminUsername,
      adminPassword,
      host,
      port,
      instanceName: instanceName || undefined,
      newUsername: username || 'mat_collector',
      newPassword: password,
    });
  }, [
    provisionMutation,
    adminUsername,
    adminPassword,
    host,
    port,
    instanceName,
    username,
    password,
    hasCommonFieldErrors,
  ]);

  const showError = (value: string | number | undefined) =>
    submitted && !value
      ? t('sqlServerCollector.userSetup.validationRequired')
      : undefined;

  return (
    <SpaceBetween size="l">
      <Alert type="info">{t('sqlServerCollector.userSetup.infoAlert')}</Alert>

      <Container
        header={
          <Header
            variant="h3"
            description={t(
              'sqlServerCollector.userSetup.connectionDetailsDescription',
            )}
          >
            {t('sqlServerCollector.userSetup.connectionDetailsHeader')}
          </Header>
        }
      >
        <SpaceBetween size="m">
          <ColumnLayout columns={2}>
            <FormField
              label={t('sqlServerCollector.userSetup.hostLabel')}
              description={t('sqlServerCollector.userSetup.hostDescription')}
              errorText={showError(host)}
            >
              <Input
                value={host}
                onChange={({ detail }) =>
                  onConnectionInfoChange({ host: detail.value })
                }
                placeholder="sqlserver.example.com"
              />
            </FormField>
            <FormField
              label={t('sqlServerCollector.userSetup.portLabel')}
              description={t('sqlServerCollector.userSetup.portDescription')}
              errorText={showError(port)}
            >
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
          <FormField
            label={t('sqlServerCollector.userSetup.instanceLabel')}
            description={t('sqlServerCollector.userSetup.instanceDescription')}
          >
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
          <Header
            variant="h3"
            description={t(
              'sqlServerCollector.userSetup.creationMethodDescription',
            )}
          >
            {t('sqlServerCollector.userSetup.creationMethodHeader')}
          </Header>
        }
      >
        <SpaceBetween size="m">
          <FormField
            label={t('sqlServerCollector.userSetup.creationMethodLabel')}
            description={t(
              'sqlServerCollector.userSetup.creationMethodFieldDescription',
            )}
          >
            <RadioGroup
              value={creationMethod}
              onChange={({ detail }) =>
                setCreationMethod(detail.value as 'script' | 'automatic')
              }
              items={[
                {
                  value: 'script',
                  label: t('sqlServerCollector.userSetup.methodScript'),
                  description: t(
                    'sqlServerCollector.userSetup.methodScriptDescription',
                  ),
                },
                {
                  value: 'automatic',
                  label: t('sqlServerCollector.userSetup.methodAutomatic'),
                  description: t(
                    'sqlServerCollector.userSetup.methodAutomaticDescription',
                  ),
                },
              ]}
            />
          </FormField>

          <ColumnLayout columns={2}>
            <FormField
              label={t('sqlServerCollector.userSetup.collectorUsernameLabel')}
              description={t(
                'sqlServerCollector.userSetup.collectorUsernameDescription',
              )}
              errorText={showError(username)}
            >
              <Input
                value={username}
                onChange={({ detail }) =>
                  onConnectionInfoChange({ username: detail.value })
                }
                placeholder="mat_collector"
              />
            </FormField>
            <FormField
              label={t('sqlServerCollector.userSetup.collectorPasswordLabel')}
              description={t(
                'sqlServerCollector.userSetup.collectorPasswordDescription',
              )}
              errorText={showError(password)}
            >
              <Input
                value={password}
                onChange={({ detail }) =>
                  onConnectionInfoChange({ password: detail.value })
                }
                type="password"
              />
            </FormField>
          </ColumnLayout>

          {creationMethod === 'script' && (
            <SpaceBetween size="m">
              <Box float="right">
                <Button
                  onClick={handleGenerateScript}
                  loading={scriptQuery.isFetching}
                >
                  {t('sqlServerCollector.userSetup.generateScript')}
                </Button>
              </Box>
              {generatedScript && (
                <SpaceBetween size="xs">
                  <Box float="right">
                    <Button iconName="copy" onClick={handleCopyScript}>
                      {scriptCopied
                        ? t('sqlServerCollector.userSetup.scriptCopied')
                        : t('sqlServerCollector.userSetup.copyScript')}
                    </Button>
                  </Box>
                  <Box>
                    <pre
                      style={{
                        backgroundColor: '#f2f3f3',
                        padding: '12px',
                        borderRadius: '4px',
                        overflow: 'auto',
                        maxHeight: '400px',
                        fontSize: '13px',
                        lineHeight: '1.5',
                        margin: 0,
                      }}
                    >
                      {generatedScript}
                    </pre>
                  </Box>
                </SpaceBetween>
              )}
            </SpaceBetween>
          )}

          {creationMethod === 'automatic' && (
            <SpaceBetween size="m">
              <Alert type="info">
                {t('sqlServerCollector.userSetup.adminCredentialsDescription')}
              </Alert>
              <ColumnLayout columns={2}>
                <FormField
                  label={t('sqlServerCollector.userSetup.adminUsernameLabel')}
                  description={t(
                    'sqlServerCollector.userSetup.adminUsernameDescription',
                  )}
                  errorText={showError(adminUsername)}
                >
                  <Input
                    value={adminUsername}
                    onChange={({ detail }) => setAdminUsername(detail.value)}
                    placeholder="sa"
                  />
                </FormField>
                <FormField
                  label={t('sqlServerCollector.userSetup.adminPasswordLabel')}
                  description={t(
                    'sqlServerCollector.userSetup.adminPasswordDescription',
                  )}
                  errorText={showError(adminPassword)}
                >
                  <Input
                    value={adminPassword}
                    onChange={({ detail }) => setAdminPassword(detail.value)}
                    type="password"
                  />
                </FormField>
              </ColumnLayout>
              <Box float="right">
                <Button
                  onClick={handleProvision}
                  loading={provisionMutation.isPending}
                >
                  {t('sqlServerCollector.userSetup.executeProvision')}
                </Button>
              </Box>
              {provisionResult?.success && (
                <Alert type="success">
                  {t('sqlServerCollector.userSetup.provisionSuccess', {
                    username: provisionResult.username,
                  })}
                </Alert>
              )}
              {provisionResult && !provisionResult.success && (
                <Alert
                  type="error"
                  header={t('sqlServerCollector.userSetup.provisionFailed')}
                >
                  <ul style={{ margin: 0, paddingLeft: '16px' }}>
                    {provisionResult.errors.map((err, idx) => (
                      <li key={idx}>
                        {err.code}: {err.message}
                      </li>
                    ))}
                  </ul>
                </Alert>
              )}
            </SpaceBetween>
          )}
        </SpaceBetween>
      </Container>

      {userSetupCompleted && (
        <Alert type="success">
          {t('sqlServerCollector.userSetup.setupCompleteSuccess')}
        </Alert>
      )}

      {!userSetupCompleted && navigationAttempted && (
        <Alert type="error">
          {t('sqlServerCollector.userSetup.setupIncompleteError')}
        </Alert>
      )}

      {!userSetupCompleted && !navigationAttempted && (
        <Alert type="info">
          {t('sqlServerCollector.userSetup.setupIncompleteHint')}
        </Alert>
      )}
    </SpaceBetween>
  );
};

export default UserSetupStep;
