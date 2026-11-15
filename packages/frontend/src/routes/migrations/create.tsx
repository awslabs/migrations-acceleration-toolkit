/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Migration Creation Page
 *
 * Start a new workflow migration with input configuration
 */

import { useState, useEffect, useMemo } from 'react';
import {
  ContentLayout,
  Header,
  Container,
  SpaceBetween,
  Form,
  FormField,
  Button,
  Select,
  SelectProps,
  Input,
  Box,
  Spinner,
  TagEditor,
  TagEditorProps,
} from '@cloudscape-design/components';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import RequirePermission from '../../components/RequirePermission';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useBackend } from '../../hooks/useBackend';
import { JsonSchemaForm } from '../../components/JsonSchemaForm/index.js';
import {
  formatMigrationTags,
  useTagEditorI18nStrings,
} from '../../utils/migration-tags';
import { starterTemplatePurpose } from '../../i18n/predefined-copy';
import { z } from 'zod';

// Search params schema for pre-populating workflow selection
const searchParamsSchema = z.object({
  workflowId: z.string().optional(),
  version: z.string().optional(),
});

export const Route = createFileRoute('/migrations/create')({
  component: GuardedRouteComponent,
  validateSearch: searchParamsSchema,
});

/**
 * Creating a migration needs `platform:migration.create`, and this form builds itself
 * from the workflow catalogue — a read that is refused to the same user. So a caller
 * who cannot create one is told so, rather than shown a form that populates with
 * nothing and fails on submit.
 */
function GuardedRouteComponent() {
  return (
    <RequirePermission permission="platform:migration.create">
      <RouteComponent />
    </RequirePermission>
  );
}

function RouteComponent() {
  const nav = useNavigate();
  const backend = useBackend();
  const searchParams = Route.useSearch();
  const { t } = useTranslation('migrations');
  const tagEditorI18nStrings = useTagEditorI18nStrings();

  // Form state
  const [selectedWorkflow, setSelectedWorkflow] =
    useState<SelectProps.Option | null>(null);
  const [selectedVersion, setSelectedVersion] =
    useState<SelectProps.Option | null>(null);
  // Which migration role template the new migration's roles come from. Preselected
  // with the default one below; the creator is free to choose another.
  const [selectedRoleTemplate, setSelectedRoleTemplate] =
    useState<SelectProps.Option | null>(null);
  const [migrationName, setMigrationName] = useState('');
  // Set once the user types in the name field, so the derived default name
  // stops overwriting their input when the workflow selection changes.
  const [nameEdited, setNameEdited] = useState(false);
  const [showNameError, setShowNameError] = useState(false);
  const [migrationDescription, setMigrationDescription] = useState('');
  const [migrationTags, setMigrationTags] = useState<TagEditorProps.Tag[]>([]);
  const [inputValues, setInputValues] = useState<Record<string, any>>({});
  const [error, setError] = useState<string | null>(null);

  // Fetch all workflows for the dropdown
  const { data: workflowsData, isLoading: workflowsLoading } = useQuery({
    ...backend.workflows.list.queryOptions({}),
  });

  // Fetch selected workflow details (to get versions and input schema)
  const { data: workflowDetails, isLoading: workflowDetailsLoading } = useQuery(
    {
      ...backend.workflows.get.queryOptions({
        workflowId: selectedWorkflow?.value || '',
        version: selectedVersion?.value,
      }),
      enabled: !!selectedWorkflow?.value,
    },
  );

  // The role templates this user may choose between. A *choices* read, not the
  // administrative one: picking a template is part of creating a migration, so it
  // does not need the permission that curating them does.
  const { data: roleTemplatesData, isLoading: roleTemplatesLoading } = useQuery(
    {
      ...backend.roleTemplates.listChoices.queryOptions(),
    },
  );

  const roleTemplateOptions: SelectProps.Option[] = useMemo(
    () =>
      (roleTemplatesData?.templates ?? []).map((template) => ({
        value: template.id,
        label: template.isDefault
          ? t('create.roleTemplateDefaultOption', { name: template.name })
          : template.name,
        description:
          // Translated while it is still the seeded purpose; an operator's own
          // wording is shown as they wrote it.
          starterTemplatePurpose(t, template) ??
          t('create.roleTemplateRoleCount', { count: template.roleCount }),
      })),
    [roleTemplatesData?.templates, t],
  );

  // Preselect the default template, once, and only while the user has not chosen:
  // requirement 6 asks for the default to be selected *and* for the creator to be
  // able to change it.
  useEffect(() => {
    if (selectedRoleTemplate) return;
    const templates = roleTemplatesData?.templates ?? [];
    if (templates.length === 0) return;
    const preferred = templates.find((template) => template.isDefault);
    if (!preferred) return;
    setSelectedRoleTemplate(
      roleTemplateOptions.find((option) => option.value === preferred.id) ??
        null,
    );
  }, [roleTemplatesData?.templates, roleTemplateOptions, selectedRoleTemplate]);

  // Start migration mutation
  const startMigration = useMutation({
    ...backend.migrations.start.mutationOptions(),
    onSuccess: (result) => {
      // Navigate to the migration viewer using the migration UUID
      nav({
        to: '/migrations/$executionId',
        params: { executionId: result.migrationId },
      });
    },
    onError: (err) => {
      setError(err.message || 'Failed to start migration');
    },
  });

  // Build workflow options for dropdown. The list carries one entry per
  // workflow, so the version it advertises is that workflow's latest.
  const workflowOptions: SelectProps.Option[] = useMemo(() => {
    if (!workflowsData?.workflows) return [];
    return workflowsData.workflows.map((w) => ({
      value: w.workflowId,
      label: w.name,
      description: t('create.workflowLatestVersion', { version: w.version }),
    }));
  }, [workflowsData, t]);

  // Build version options for dropdown
  const versionOptions: SelectProps.Option[] = useMemo(() => {
    if (!workflowDetails?.versions) return [];
    return workflowDetails.versions.map((v) => ({
      value: v.version,
      label: `v${v.version}${v.isLatest ? ' (latest)' : ''}`,
      description: v.changeTitle || v.name,
    }));
  }, [workflowDetails]);

  // Track if we've already initialized from search params
  const [initializedFromParams, setInitializedFromParams] = useState(false);

  // Pre-populate from search params (only once on initial load)
  useEffect(() => {
    if (initializedFromParams) return;
    if (searchParams.workflowId && workflowOptions.length > 0) {
      const option = workflowOptions.find(
        (o) => o.value === searchParams.workflowId,
      );
      if (option && !selectedWorkflow) {
        setSelectedWorkflow(option);
      }
    }
  }, [
    searchParams.workflowId,
    workflowOptions,
    initializedFromParams,
    selectedWorkflow,
  ]);

  // Pre-populate version from search params (only once on initial load) and
  // default to the latest version whenever no version is selected. The
  // default-to-latest fallback must run on every workflow change so the
  // migration settings section reappears after switching workflows.
  useEffect(() => {
    if (versionOptions.length === 0 || selectedVersion) return;

    if (!initializedFromParams && searchParams.version) {
      const option = versionOptions.find(
        (o) => o.value === searchParams.version,
      );
      if (option) {
        setSelectedVersion(option);
        setInitializedFromParams(true); // Mark as initialized after setting version
        return;
      }
    }

    // Default to latest version
    const latestOption = versionOptions.find((o) =>
      o.label?.includes('latest'),
    );
    if (latestOption) {
      setSelectedVersion(latestOption);
    }
    setInitializedFromParams(true);
  }, [
    searchParams.version,
    versionOptions,
    initializedFromParams,
    selectedVersion,
  ]);

  // Get input schema from workflow version
  const inputSchema = useMemo(() => {
    if (!workflowDetails?.version?.inputSchema) return null;
    try {
      return typeof workflowDetails.version.inputSchema === 'string'
        ? JSON.parse(workflowDetails.version.inputSchema)
        : workflowDetails.version.inputSchema;
    } catch {
      return null;
    }
  }, [workflowDetails]);

  // True when the selected workflow version declares input parameters — the
  // Migration settings section is only rendered for those workflows.
  const hasInputParams = useMemo(() => {
    const properties = inputSchema?.properties;
    return !!properties && Object.keys(properties).length > 0;
  }, [inputSchema]);

  // Description of the selected workflow version, shown read-only below Version
  const workflowDescription = workflowDetails?.version?.description?.trim();

  // Generate default migration name based on selected workflow
  const defaultMigrationName = useMemo(() => {
    const workflowName = selectedWorkflow?.label || 'Migration';
    const now = new Date();
    const pad = (n: number) => n.toString().padStart(2, '0');
    const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
    return `${workflowName} - ${dateStr}`;
  }, [selectedWorkflow]);

  // Prefill the name with the default until the user edits it
  useEffect(() => {
    if (nameEdited) return;
    setMigrationName(defaultMigrationName);
  }, [defaultMigrationName, nameEdited]);

  const nameError =
    showNameError && !migrationName.trim()
      ? t('create.nameRequiredError')
      : undefined;

  // Handle form submission
  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    if (!selectedWorkflow?.value) {
      setError(t('create.selectWorkflowError'));
      return;
    }

    const name = migrationName.trim();
    if (!name) {
      setShowNameError(true);
      return;
    }

    // Convert tag editor tags to simple string array
    const tags = formatMigrationTags(migrationTags);

    const description = migrationDescription.trim();

    startMigration.mutate({
      workflowId: selectedWorkflow.value,
      version: selectedVersion?.value || 'latest',
      name,
      description: description || undefined,
      tags: tags.length > 0 ? tags : undefined,
      input: inputValues,
      // Omitted rather than guessed when there is nothing to choose from: the
      // backend then falls back to the default template, or to the migration's
      // own roles if the installation has no templates at all.
      roleTemplateId: selectedRoleTemplate?.value || undefined,
    });
  };

  // Handle workflow selection change
  const handleWorkflowChange = (option: SelectProps.Option | null) => {
    setSelectedWorkflow(option);
    setSelectedVersion(null);
    setInputValues({});
  };

  // Handle version selection change
  const handleVersionChange = (option: SelectProps.Option | null) => {
    setSelectedVersion(option);
    setInputValues({});
  };

  return (
    <ContentLayout
      header={
        <Header variant="h1" description={t('create.description')}>
          {t('create.title')}
        </Header>
      }
    >
      <form onSubmit={handleSubmit}>
        <Form
          actions={
            <SpaceBetween size="xs" direction="horizontal">
              <Button variant="link" onClick={() => nav({ to: '/migrations' })}>
                {t('common:actions.cancel')}
              </Button>
              <Button
                variant="primary"
                formAction="submit"
                loading={startMigration.isPending}
                disabled={!selectedWorkflow}
              >
                {t('create.submitButton')}
              </Button>
            </SpaceBetween>
          }
          errorText={error}
        >
          <SpaceBetween size="l">
            {/* Workflow Selection */}
            <Container
              header={
                <Header variant="h2">{t('create.workflowSelection')}</Header>
              }
            >
              <SpaceBetween size="m">
                <FormField
                  label={t('create.workflowLabel')}
                  description={t('create.workflowDescription')}
                >
                  {workflowsLoading ? (
                    <Spinner />
                  ) : (
                    <Select
                      selectedOption={selectedWorkflow}
                      onChange={({ detail }) =>
                        handleWorkflowChange(detail.selectedOption)
                      }
                      options={workflowOptions}
                      placeholder={t('create.workflowPlaceholder')}
                      filteringType="auto"
                      loadingText={t('create.workflowLoading')}
                      empty={t('create.workflowEmpty')}
                    />
                  )}
                </FormField>

                <FormField
                  label={t('create.versionLabel')}
                  description={t('create.versionDescription')}
                >
                  {selectedWorkflow && workflowDetailsLoading ? (
                    <Spinner />
                  ) : (
                    <Select
                      selectedOption={selectedVersion}
                      onChange={({ detail }) =>
                        handleVersionChange(detail.selectedOption)
                      }
                      options={versionOptions}
                      // Versions only exist once a workflow is picked
                      disabled={!selectedWorkflow}
                      placeholder={t('create.versionPlaceholder')}
                      filteringType="auto"
                      loadingText={t('create.versionLoading')}
                      empty={t('create.versionEmpty')}
                    />
                  )}
                </FormField>

                <FormField
                  label={t('create.workflowDescLabel')}
                  description={t('create.workflowDescDescription')}
                >
                  {selectedWorkflow && workflowDetailsLoading ? (
                    <Spinner />
                  ) : (
                    <Box
                      variant="p"
                      color={
                        workflowDescription ? undefined : 'text-status-inactive'
                      }
                    >
                      {workflowDescription ||
                        (selectedWorkflow
                          ? t('create.workflowDescNone')
                          : t('create.workflowDescEmpty'))}
                    </Box>
                  )}
                </FormField>

                {/* Input parameters of the selected workflow version */}
                {selectedWorkflow && selectedVersion && hasInputParams && (
                  <SpaceBetween size="m">
                    <Header variant="h3" description={t('create.settingsInfo')}>
                      {t('create.settings')}
                    </Header>
                    <JsonSchemaForm
                      schema={inputSchema}
                      value={inputValues}
                      onChange={setInputValues}
                      availableOutputs={[]}
                    />
                  </SpaceBetween>
                )}
              </SpaceBetween>
            </Container>

            {/* Migration Details */}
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
                    value={migrationName}
                    onChange={({ detail }) => {
                      setNameEdited(true);
                      setMigrationName(detail.value);
                    }}
                    onBlur={() => setShowNameError(true)}
                    placeholder={defaultMigrationName}
                  />
                </FormField>
                <FormField
                  label={t('create.descriptionLabel')}
                  description={t('create.descriptionDescription')}
                >
                  <Input
                    value={migrationDescription}
                    onChange={({ detail }) =>
                      setMigrationDescription(detail.value)
                    }
                    placeholder={t('create.descriptionPlaceholder')}
                  />
                </FormField>
                <FormField
                  label={t('create.roleTemplateLabel')}
                  description={t('create.roleTemplateDescription')}
                >
                  {roleTemplatesLoading ? (
                    <Spinner />
                  ) : (
                    <Select
                      selectedOption={selectedRoleTemplate}
                      onChange={({ detail }) =>
                        setSelectedRoleTemplate(detail.selectedOption)
                      }
                      options={roleTemplateOptions}
                      placeholder={t('create.roleTemplatePlaceholder')}
                      empty={t('create.roleTemplateEmpty')}
                      disabled={roleTemplateOptions.length === 0}
                    />
                  )}
                </FormField>
                <FormField
                  label={t('create.tagsLabel')}
                  description={t('create.tagsDescription')}
                >
                  <TagEditor
                    tags={migrationTags}
                    onChange={({ detail }) =>
                      setMigrationTags([...detail.tags])
                    }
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
