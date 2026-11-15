/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Alert,
  Button,
  Container,
  ContentLayout,
  Form,
  FormField,
  Header,
  Input,
  SpaceBetween,
} from '@cloudscape-design/components';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import RequirePermission from '../components/RequirePermission';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useBackend } from '../hooks/useBackend';
import { useMutation } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';

export const Route = createFileRoute('/engines/register')({
  component: GuardedRouteComponent,
});

/** R12: administrative page — gated on the permission its content needs. */
function GuardedRouteComponent() {
  return (
    <RequirePermission permission="platform:engine.view">
      <RouteComponent />
    </RequirePermission>
  );
}

function RouteComponent() {
  const { t } = useTranslation('engines');
  const api = useBackend();

  const nav = useNavigate();
  const [version, setVersion] = useState('');
  const [imageName, setImageName] = useState('');
  const [imageNameError, setImageNameError] = useState<string | undefined>();

  const registerMutation = useMutation({
    ...api.engines.registerEngine.mutationOptions(),
    onSuccess: (result) => {
      // Navigate immediately to the engine detail page
      nav({ to: '/engines/$engineId', params: { engineId: result.engineId } });
    },
    onError: (error) => {
      // Surface duplicate-engine errors as inline field validation
      if (error instanceof TRPCClientError && error.data?.code === 'CONFLICT') {
        setImageNameError(error.message);
      }
    },
  });

  const clear = useCallback(() => {
    setVersion('');
    setImageName('');
    setImageNameError(undefined);
    registerMutation.reset();
  }, [registerMutation]);

  const registerEngine = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setImageNameError(undefined);

    registerMutation.mutate({
      dockerImageName: imageName,
      version,
    });
  };

  // Derive a generic error message for non-conflict failures
  const genericError =
    registerMutation.isError &&
    !(
      registerMutation.error instanceof TRPCClientError &&
      registerMutation.error.data?.code === 'CONFLICT'
    )
      ? registerMutation.error instanceof Error
        ? registerMutation.error.message
        : 'An unexpected error occurred. Please try again.'
      : null;

  return (
    <ContentLayout
      header={
        <Header variant="h1" description={t('register.description')}>
          {t('register.title')}
        </Header>
      }
    >
      <form onSubmit={registerEngine}>
        <Form
          errorText={genericError ?? undefined}
          actions={
            <SpaceBetween size="xs" direction="horizontal">
              <Button formAction="none" onClick={() => nav({ to: '/engines' })}>
                {t('common:actions.back')}
              </Button>
              <Button formAction="none" onClick={() => clear()}>
                {t('common:actions.clear')}
              </Button>
              <Button
                variant="primary"
                formAction="submit"
                loading={registerMutation.isPending}
              >
                {t('common:actions.submit')}
              </Button>
            </SpaceBetween>
          }
        >
          <Container>
            <SpaceBetween size="m">
              {imageNameError && (
                <Alert type="error" header={t('register.alreadyRegistered')}>
                  {imageNameError}
                </Alert>
              )}
              <FormField
                label={t('register.dockerImageLabel')}
                description={t('register.dockerImageDescription')}
                errorText={imageNameError}
              >
                <Input
                  value={imageName}
                  onChange={(e) => {
                    setImageName(e.detail.value);
                    if (imageNameError) setImageNameError(undefined);
                  }}
                  placeholder={t('register.dockerImagePlaceholder')}
                  invalid={!!imageNameError}
                />
              </FormField>
              <FormField
                label={t('register.versionLabel')}
                description={t('register.versionDescription')}
              >
                <Input
                  value={version}
                  onChange={(e) => setVersion(e.detail.value)}
                  placeholder={t('register.versionPlaceholder')}
                />
              </FormField>
            </SpaceBetween>
          </Container>
        </Form>
      </form>
    </ContentLayout>
  );
}
