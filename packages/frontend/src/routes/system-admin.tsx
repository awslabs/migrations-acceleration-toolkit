/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Alert,
  Box,
  Button,
  Container,
  ContentLayout,
  FormField,
  Header,
  Input,
  SpaceBetween,
  Spinner,
  StatusIndicator,
  Tabs,
} from '@cloudscape-design/components';
import { useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { createFileRoute } from '@tanstack/react-router';
import RequirePermission from '../components/RequirePermission';
import SystemRoles from '../components/SystemRoles';
import { useCanCall } from '../hooks/useCanCall';
import { useBackend } from '../hooks/useBackend';
import { useTranslation } from 'react-i18next';

export const Route = createFileRoute('/system-admin')({
  component: GuardedSystemAdminPage,
});

/** R12: administrative page — gated on the permission its content needs. */
function GuardedSystemAdminPage() {
  return (
    <RequirePermission permission="platform:system.settings.view">
      <SystemAdminPage />
    </RequirePermission>
  );
}

function SystemAdminPage() {
  const { t } = useTranslation('system-admin');
  const api = useBackend();
  const queryClient = useQueryClient();
  const [apiKeyValue, setApiKeyValue] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);
  const canCall = useCanCall();
  const canManageRoles = canCall('permissions.listSystemRoles');
  const canEditCredentials = canCall('kiroCredentials.update');

  const statusQuery = useQuery(api.kiroCredentials.getStatus.queryOptions({}));

  const uploadMutation = useMutation({
    ...api.kiroCredentials.update.mutationOptions(),
    onSuccess: (data) => {
      setUploadSuccess(data.message);
      setUploadError(null);
      setApiKeyValue('');
      queryClient.invalidateQueries({
        queryKey: api.kiroCredentials.getStatus.queryKey({}),
      });
    },
    onError: (error) => {
      setUploadError(error.message);
      setUploadSuccess(null);
    },
  });

  const isApiKeyEmpty = apiKeyValue.trim().length === 0;

  const handleSubmit = useCallback(() => {
    if (isApiKeyEmpty) return;
    setUploadError(null);
    setUploadSuccess(null);
    uploadMutation.mutate({ apiKey: apiKeyValue });
  }, [apiKeyValue, isApiKeyEmpty, uploadMutation]);

  return (
    <ContentLayout
      header={
        <Header variant="h1" description={t('pageDescription')}>
          {t('pageTitle')}
        </Header>
      }
    >
      <Tabs
        tabs={[
          {
            id: 'credentials',
            label: t('tabs.credentials'),
            content: (
              <SpaceBetween size="l">
                {uploadSuccess && (
                  <Alert
                    type="success"
                    dismissible
                    onDismiss={() => setUploadSuccess(null)}
                  >
                    {uploadSuccess}
                  </Alert>
                )}
                {uploadError && (
                  <Alert
                    type="error"
                    dismissible
                    onDismiss={() => setUploadError(null)}
                  >
                    {uploadError}
                  </Alert>
                )}
                <Container
                  header={
                    <Header
                      variant="h2"
                      description={t('credentials.description')}
                    >
                      {t('credentials.title')}
                    </Header>
                  }
                >
                  <SpaceBetween size="m">
                    {statusQuery.isLoading ? (
                      <Spinner />
                    ) : (
                      <Box>
                        <StatusIndicator
                          type={
                            statusQuery.data?.configured ? 'success' : 'warning'
                          }
                        >
                          {statusQuery.data?.configured
                            ? t('credentials.configured')
                            : t('credentials.notConfigured')}
                        </StatusIndicator>
                      </Box>
                    )}
                    <FormField
                      label={t('credentials.apiKeyLabel')}
                      description={t('credentials.apiKeyDescription')}
                      errorText={
                        apiKeyValue.length > 0 && isApiKeyEmpty
                          ? t('credentials.validationEmpty')
                          : undefined
                      }
                    >
                      <Input
                        type="password"
                        value={apiKeyValue}
                        onChange={({ detail }) => {
                          setApiKeyValue(detail.value);
                          setUploadError(null);
                          setUploadSuccess(null);
                        }}
                        placeholder={t('credentials.apiKeyPlaceholder')}
                      />
                    </FormField>
                    <Button
                      onClick={handleSubmit}
                      loading={uploadMutation.isPending}
                      // Viewing system settings and changing them are separate
                      // permissions, so a viewer sees the field and a disabled Save.
                      disabled={isApiKeyEmpty || !canEditCredentials}
                    >
                      {t('credentials.saveButton')}
                    </Button>
                  </SpaceBetween>
                </Container>
              </SpaceBetween>
            ),
          },
          // Platform-wide role membership (R8). Shown only to a caller who may read
          // the roles; the tab's own controls are gated again by what they may
          // change, and every procedure behind it refuses on its own (R9).
          ...(canManageRoles
            ? [
                {
                  id: 'system-roles',
                  label: t('tabs.systemRoles'),
                  content: <SystemRoles />,
                },
              ]
            : []),
        ]}
      />
    </ContentLayout>
  );
}
