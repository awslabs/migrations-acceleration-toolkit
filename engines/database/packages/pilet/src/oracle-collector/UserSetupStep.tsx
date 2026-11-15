/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useState, useCallback, useMemo } from 'react';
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

type UserScope = 'pdb' | 'cdb';

type OracleVersion = '11g' | '12c+';

export interface UserSetupStepProps {
  host: string;
  port: number;
  connectType: 'SID' | 'SERVICE_NAME';
  connectValue: string;
  username: string;
  password: string;
  userScope: UserScope;
  oracleVersion: OracleVersion;
  userSetupCompleted: boolean;
  navigationAttempted: boolean;
  onConnectionInfoChange: (info: {
    host?: string;
    port?: number;
    connectType?: 'SID' | 'SERVICE_NAME';
    connectValue?: string;
    username?: string;
    password?: string;
  }) => void;
  onUserScopeChange: (scope: UserScope) => void;
  onVersionChange: (version: OracleVersion) => void;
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
  connectType,
  connectValue,
  username,
  password,
  userScope,
  oracleVersion,
  userSetupCompleted,
  navigationAttempted,
  onConnectionInfoChange,
  onUserScopeChange,
  onVersionChange,
  onUserSetupCompleted,
}) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();

  const [creationMethod, setCreationMethod] = useState<'script' | 'automatic'>(
    'script',
  );
  const [generatedScript, setGeneratedScript] = useState<string | null>(null);
  const [scriptCopied, setScriptCopied] = useState(false);
  const [dbaUsername, setDbaUsername] = useState('');
  const [dbaPassword, setDbaPassword] = useState('');
  const [provisionResult, setProvisionResult] =
    useState<ProvisionResult | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const effectiveUsername = useMemo(() => {
    const name = username || 'mat_collector';
    if (userScope !== 'cdb') return name;
    const upper = name.toUpperCase();
    if (upper.startsWith('C##')) return name;
    return `C##${name}`;
  }, [username, userScope]);

  const scriptQuery = useQuery({
    ...api.collector.oracle.generateUserScript.queryOptions({
      username: username || 'mat_collector',
      password,
      userScope,
      oracleVersion,
    }),
    enabled: false,
  });

  const hasCommonFieldErrors =
    !host || !port || !connectValue || !username || !password;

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
    api.collector.oracle.provisionUser.mutationOptions({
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
    if (hasCommonFieldErrors || !dbaUsername || !dbaPassword) return;
    provisionMutation.mutate({
      dbaUsername,
      dbaPassword,
      host,
      port,
      connectType,
      connectValue,
      newUsername: username || 'mat_collector',
      newPassword: password,
      userScope,
      oracleVersion,
    });
  }, [
    provisionMutation,
    dbaUsername,
    dbaPassword,
    host,
    port,
    connectType,
    connectValue,
    username,
    password,
    userScope,
    oracleVersion,
    hasCommonFieldErrors,
  ]);

  const showError = (value: string | number | undefined) =>
    submitted && !value
      ? t('oracleCollector.userSetup.validationRequired')
      : undefined;

  return (
    <SpaceBetween size="l">
      <Alert type="info">{t('oracleCollector.userSetup.infoAlert')}</Alert>

      <Container
        header={
          <Header
            variant="h3"
            description={t(
              'oracleCollector.userSetup.connectionDetailsDescription',
            )}
          >
            {t('oracleCollector.userSetup.connectionDetailsHeader')}
          </Header>
        }
      >
        <SpaceBetween size="m">
          <ColumnLayout columns={2}>
            <FormField
              label={t('oracleCollector.userSetup.hostLabel')}
              description={t('oracleCollector.userSetup.hostDescription')}
              errorText={showError(host)}
            >
              <Input
                value={host}
                onChange={({ detail }) =>
                  onConnectionInfoChange({ host: detail.value })
                }
                placeholder="oracle.example.com"
              />
            </FormField>
            <FormField
              label={t('oracleCollector.userSetup.portLabel')}
              description={t('oracleCollector.userSetup.portDescription')}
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
          <FormField label={t('oracleCollector.connection.oracleVersionLabel')}>
            <RadioGroup
              value={oracleVersion}
              onChange={({ detail }) =>
                onVersionChange(detail.value as OracleVersion)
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
            description={
              connectType === 'SERVICE_NAME'
                ? t('oracleCollector.userSetup.serviceNameDescription')
                : t('oracleCollector.userSetup.sidDescription')
            }
            errorText={showError(connectValue)}
          >
            <Input
              value={connectValue}
              onChange={({ detail }) =>
                onConnectionInfoChange({ connectValue: detail.value })
              }
              placeholder={
                connectType === 'SERVICE_NAME' ? 'orcl.example.com' : 'ORCL'
              }
            />
          </FormField>
        </SpaceBetween>
      </Container>

      <Container
        header={
          <Header
            variant="h3"
            description={t(
              'oracleCollector.userSetup.creationMethodDescription',
            )}
          >
            {t('oracleCollector.userSetup.creationMethodHeader')}
          </Header>
        }
      >
        <SpaceBetween size="m">
          <FormField
            label={t('oracleCollector.userSetup.userScopeLabel')}
            description={t('oracleCollector.userSetup.userScopeDescription')}
          >
            <RadioGroup
              value={userScope}
              onChange={({ detail }) =>
                onUserScopeChange(detail.value as UserScope)
              }
              items={[
                {
                  value: 'pdb',
                  label: t('oracleCollector.userSetup.scopePdb'),
                  description: t(
                    'oracleCollector.userSetup.scopePdbDescription',
                  ),
                },
                {
                  value: 'cdb',
                  label: t('oracleCollector.userSetup.scopeCdb'),
                  description: t(
                    'oracleCollector.userSetup.scopeCdbDescription',
                  ),
                },
              ]}
            />
          </FormField>

          <FormField
            label={t('oracleCollector.userSetup.creationMethodLabel')}
            description={t(
              'oracleCollector.userSetup.creationMethodFieldDescription',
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
                  label: t('oracleCollector.userSetup.methodScript'),
                  description: t(
                    'oracleCollector.userSetup.methodScriptDescription',
                  ),
                },
                {
                  value: 'automatic',
                  label: t('oracleCollector.userSetup.methodAutomatic'),
                  description: t(
                    'oracleCollector.userSetup.methodAutomaticDescription',
                  ),
                },
              ]}
            />
          </FormField>

          <ColumnLayout columns={2}>
            <FormField
              label={t('oracleCollector.userSetup.collectorUsernameLabel')}
              description={t(
                'oracleCollector.userSetup.collectorUsernameDescription',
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
              label={t('oracleCollector.userSetup.collectorPasswordLabel')}
              description={t(
                'oracleCollector.userSetup.collectorPasswordDescription',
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

          {userScope === 'cdb' && (
            <Alert type="info">
              {t('oracleCollector.userSetup.cdbUsernamePreview', {
                username: effectiveUsername,
              })}
            </Alert>
          )}

          {creationMethod === 'script' && (
            <SpaceBetween size="m">
              <Box float="right">
                <Button
                  onClick={handleGenerateScript}
                  loading={scriptQuery.isFetching}
                >
                  {t('oracleCollector.userSetup.generateScript')}
                </Button>
              </Box>
              {generatedScript && (
                <SpaceBetween size="xs">
                  <Box float="right">
                    <Button iconName="copy" onClick={handleCopyScript}>
                      {scriptCopied
                        ? t('oracleCollector.userSetup.scriptCopied')
                        : t('oracleCollector.userSetup.copyScript')}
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
                {t('oracleCollector.userSetup.dbaCredentialsDescription')}
              </Alert>
              {userScope === 'pdb' && (
                <Alert type="warning">
                  {t('oracleCollector.userSetup.cdbWarningPdb')}
                </Alert>
              )}
              {userScope === 'cdb' && (
                <Alert type="info">
                  {t('oracleCollector.userSetup.cdbInfoCdb')}
                </Alert>
              )}
              <ColumnLayout columns={2}>
                <FormField
                  label={t('oracleCollector.userSetup.dbaUsernameLabel')}
                  description={t(
                    'oracleCollector.userSetup.dbaUsernameDescription',
                  )}
                  errorText={showError(dbaUsername)}
                >
                  <Input
                    value={dbaUsername}
                    onChange={({ detail }) => setDbaUsername(detail.value)}
                    placeholder="SYSTEM"
                  />
                </FormField>
                <FormField
                  label={t('oracleCollector.userSetup.dbaPasswordLabel')}
                  description={t(
                    'oracleCollector.userSetup.dbaPasswordDescription',
                  )}
                  errorText={showError(dbaPassword)}
                >
                  <Input
                    value={dbaPassword}
                    onChange={({ detail }) => setDbaPassword(detail.value)}
                    type="password"
                  />
                </FormField>
              </ColumnLayout>
              <Box float="right">
                <Button
                  onClick={handleProvision}
                  loading={provisionMutation.isPending}
                >
                  {t('oracleCollector.userSetup.executeProvision')}
                </Button>
              </Box>
              {provisionResult?.success && (
                <Alert type="success">
                  {t('oracleCollector.userSetup.provisionSuccess', {
                    username: provisionResult.username,
                  })}
                </Alert>
              )}
              {provisionResult && !provisionResult.success && (
                <Alert
                  type="error"
                  header={t('oracleCollector.userSetup.provisionFailed')}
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
          {t('oracleCollector.userSetup.setupCompleteSuccess')}
        </Alert>
      )}

      {!userSetupCompleted && navigationAttempted && (
        <Alert type="error">
          {t('oracleCollector.userSetup.setupIncompleteError')}
        </Alert>
      )}

      {!userSetupCompleted && !navigationAttempted && (
        <Alert type="info">
          {t('oracleCollector.userSetup.setupIncompleteHint')}
        </Alert>
      )}
    </SpaceBetween>
  );
};

export default UserSetupStep;
