/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Edit Migration Route
 *
 * Laid out like the create page, but a migration that is already running can
 * only have its label changed: name, description and tags are editable, while
 * the workflow and version it runs are shown read-only for context.
 */

import {
  Alert,
  Box,
  Button,
  Container,
  ContentLayout,
  Form,
  FormField,
  Header,
  Input,
  SpaceBetween,
  Spinner,
  TagEditor,
  TagEditorProps,
} from '@cloudscape-design/components';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useBackend } from '../../../hooks/useBackend';
import {
  formatMigrationTags,
  parseMigrationTags,
  useTagEditorI18nStrings,
} from '../../../utils/migration-tags';

export const Route = createFileRoute('/migrations/$executionId/edit')({
  component: RouteComponent,
});

function RouteComponent() {
  const { executionId } = Route.useParams();
  const nav = useNavigate();
  const backend = useBackend();
  const queryClient = useQueryClient();
  const { t } = useTranslation('migrations');
  const tagEditorI18nStrings = useTagEditorI18nStrings();

  // The URL param is the migration UUID (not an execution instance ID)
  const migrationId = executionId;

  const {
    data: migrationData,
    isPending,
    error: loadError,
  } = useQuery({
    ...backend.migrations.getMigration.queryOptions({ migrationId }),
    retry: false,
  });
  const migration = migrationData?.migration;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<TagEditorProps.Tag[]>([]);
  const [showNameError, setShowNameError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The form is seeded from the migration once. Re-seeding on every fetch would
  // overwrite whatever the user has typed.
  const [seeded, setSeeded] = useState(false);

  useEffect(() => {
    if (seeded || !migration) return;
    setName(migration.name);
    setDescription(migration.description ?? '');
    setTags(parseMigrationTags(migration.tags));
    setSeeded(true);
  }, [migration, seeded]);

  // Workflow name/version are read-only here, so the workflow is only fetched
  // for its display name and description.
  const { data: workflowData, isPending: isWorkflowPending } = useQuery({
    ...backend.migrations.getWorkflow.queryOptions({
      migrationId: executionId,
      target: 'migration',
    }),
    retry: false,
  });

  const updateMigration = useMutation({
    ...backend.migrations.update.mutationOptions(),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: backend.migrations.getMigration.queryOptions({ migrationId })
          .queryKey,
      });
      nav({
        to: '/migrations/$executionId',
        params: { executionId },
      });
    },
    onError: (err) => {
      setError(err.message);
    },
  });

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setShowNameError(true);
      return;
    }

    updateMigration.mutate({
      migrationId,
      name: trimmedName,
      // An empty string clears a description the migration used to have.
      description: description.trim(),
      tags: formatMigrationTags(tags),
    });
  };

  const nameError =
    showNameError && !name.trim() ? t('create.nameRequiredError') : undefined;

  if (isPending) {
    return (
      <ContentLayout
        header={<Header variant="h1">{t('execution.loading')}</Header>}
      >
        <Box textAlign="center" padding="xxl">
          <Spinner />
        </Box>
      </ContentLayout>
    );
  }

  if (loadError || !migration) {
    return (
      <ContentLayout
        header={<Header variant="h1">{t('execution.notFound')}</Header>}
      >
        <Alert type="error">
          {loadError?.message || t('execution.notFoundMessage')}
        </Alert>
      </ContentLayout>
    );
  }

  const workflowDescription = workflowData?.version?.description?.trim();

  return (
    <ContentLayout
      header={
        <Header variant="h1" description={t('edit.description')}>
          {t('edit.title')}
        </Header>
      }
    >
      <form onSubmit={handleSubmit}>
        <Form
          actions={
            <SpaceBetween size="xs" direction="horizontal">
              <Button
                variant="link"
                onClick={() =>
                  nav({
                    to: '/migrations/$executionId',
                    params: { executionId },
                  })
                }
              >
                {t('common:actions.cancel')}
              </Button>
              <Button
                variant="primary"
                formAction="submit"
                loading={updateMigration.isPending}
              >
                {t('edit.submitButton')}
              </Button>
            </SpaceBetween>
          }
          errorText={error}
        >
          <SpaceBetween size="l">
            {/* Workflow — read-only: a running migration cannot change what it runs */}
            <Container
              header={
                <Header variant="h2" description={t('edit.workflowInfo')}>
                  {t('edit.workflowSection')}
                </Header>
              }
            >
              <SpaceBetween size="m">
                <FormField label={t('create.workflowLabel')}>
                  {isWorkflowPending ? (
                    <Spinner />
                  ) : (
                    <Box variant="p">
                      {workflowData?.version?.name || migration.workflowId}
                    </Box>
                  )}
                </FormField>
                <FormField label={t('create.versionLabel')}>
                  <Box variant="p">v{migration.workflowVersion}</Box>
                </FormField>
                <FormField label={t('create.workflowDescLabel')}>
                  {isWorkflowPending ? (
                    <Spinner />
                  ) : (
                    <Box
                      variant="p"
                      color={
                        workflowDescription ? undefined : 'text-status-inactive'
                      }
                    >
                      {workflowDescription || t('create.workflowDescNone')}
                    </Box>
                  )}
                </FormField>
              </SpaceBetween>
            </Container>

            {/* Migration details — the editable part */}
            <Container
              header={
                <Header variant="h2">{t('create.migrationDetails')}</Header>
              }
            >
              <SpaceBetween size="m">
                <FormField
                  label={t('create.nameLabel')}
                  description={t('create.nameDescription')}
                  errorText={nameError}
                >
                  <Input
                    value={name}
                    onChange={({ detail }) => setName(detail.value)}
                    onBlur={() => setShowNameError(true)}
                  />
                </FormField>
                <FormField
                  label={t('create.descriptionLabel')}
                  description={t('create.descriptionDescription')}
                >
                  <Input
                    value={description}
                    onChange={({ detail }) => setDescription(detail.value)}
                    placeholder={t('create.descriptionPlaceholder')}
                  />
                </FormField>
                <FormField
                  label={t('create.tagsLabel')}
                  description={t('create.tagsDescription')}
                >
                  <TagEditor
                    tags={tags}
                    onChange={({ detail }) => setTags([...detail.tags])}
                    keysRequest={() => Promise.resolve([])}
                    valuesRequest={() => Promise.resolve([])}
                    i18nStrings={tagEditorI18nStrings}
                  />
                </FormField>
              </SpaceBetween>
            </Container>
          </SpaceBetween>
        </Form>
      </form>
    </ContentLayout>
  );
}
