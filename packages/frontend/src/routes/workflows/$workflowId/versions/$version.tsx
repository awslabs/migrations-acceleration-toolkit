/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Alert,
  Badge,
  Box,
  Button,
  ColumnLayout,
  Container,
  ContentLayout,
  ExpandableSection,
  Header,
  KeyValuePairs,
  Link,
  Modal,
  SpaceBetween,
  Spinner,
  Table,
  TableProps,
  Tabs,
} from '@cloudscape-design/components';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import RequirePermission from '../../../../components/RequirePermission';
import { useCallback, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';

import { useTranslation } from 'react-i18next';
import { useBackend } from '../../../../hooks/useBackend';
import { XyBpmnViewer } from '../../../../components/XyBpmnViewer/index.js';
import { SchemaSection } from '../../../../components/SchemaViewer/SchemaSection.js';
import { formatTimestamp } from '../../../../utils/format-timestamp';
import type { WorkflowVersionSummary } from '../../../../types/api';
import {
  useResizableHeight,
  resizeHandleStyle,
  resizeHandleIconStyle,
} from '../../../../hooks/useResizableHeight';

export const Route = createFileRoute(
  '/workflows/$workflowId/versions/$version',
)({
  component: GuardedRouteComponent,
});

/** R12: administrative page — gated on the permission its content needs. */
function GuardedRouteComponent() {
  return (
    <RequirePermission permission="platform:workflow.view">
      <RouteComponent />
    </RequirePermission>
  );
}

/** Compare two semver strings numerically (e.g. 1.10.0 > 1.9.0). */
function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function RouteComponent() {
  const { workflowId, version: versionParam } = Route.useParams();
  const nav = useNavigate();
  const api = useBackend();
  const { t } = useTranslation('workflows');

  const { height: previewHeight, onResizeMouseDown } = useResizableHeight(500);

  // Modal states
  const [showDeleteWorkflowModal, setShowDeleteWorkflowModal] = useState(false);
  const [showDeleteVersionModal, setShowDeleteVersionModal] = useState(false);
  const [selectedVersions, setSelectedVersions] = useState<
    WorkflowVersionSummary[]
  >([]);
  const [deleteVersionsError, setDeleteVersionsError] = useState<string | null>(
    null,
  );

  // Table sorting state
  const [sortingColumn, setSortingColumn] =
    useState<TableProps.SortingColumn<WorkflowVersionSummary>>();
  const [sortingDescending, setSortingDescending] = useState(false);

  // Sub-tab state for assessment/execution BPMN viewers
  const [bpmnSubTab, setBpmnSubTab] = useState('assessment');

  // Fetch workflow with the specified version
  const { data, isLoading, error, refetch } = useQuery({
    ...api.workflows.get.queryOptions({
      workflowId,
      version: versionParam === 'latest' ? undefined : versionParam,
    }),
  });

  // Fetch the execution workflow XML (for migration-workflow types with assessment + execution phases)
  const executionWorkflowId = `${workflowId}:execution`;
  const { data: executionData } = useQuery({
    ...api.workflows.get.queryOptions({
      workflowId: executionWorkflowId,
      version: versionParam === 'latest' ? undefined : versionParam,
    }),
    retry: false,
  });

  const isMigrationWorkflow = !!executionData;

  const deleteWorkflow = useMutation({
    ...api.workflows.delete.mutationOptions(),
    onSuccess: () => {
      setShowDeleteWorkflowModal(false);
      nav({ to: '/workflows' });
    },
  });

  const deleteVersion = useMutation({
    ...api.workflows.deleteVersion.mutationOptions(),
  });

  const cloneWorkflow = useMutation({
    ...api.workflows.clone.mutationOptions(),
  });

  const [activeTab, setActiveTab] = useState('details');
  const [isDeletingVersions, setIsDeletingVersions] = useState(false);

  // Determine if viewing latest version
  const isViewingLatest = data?.version.isLatest ?? false;
  const actualVersion = data?.version.version;

  const openDeleteVersionsModal = () => {
    setDeleteVersionsError(null);
    setShowDeleteVersionModal(true);
  };

  // Delete each selected version sequentially, keeping the trail of any
  // failures so partial results can be surfaced to the user.
  const confirmDeleteVersions = async () => {
    if (selectedVersions.length === 0) return;
    setIsDeletingVersions(true);
    const failed: string[] = [];
    const deleted: string[] = [];
    for (const item of selectedVersions) {
      try {
        await deleteVersion.mutateAsync({ workflowId, version: item.version });
        deleted.push(item.version);
      } catch {
        failed.push(item.version);
      }
    }
    setIsDeletingVersions(false);

    // If the version pinned in the URL was deleted, its query would 404 —
    // redirect to latest instead of stranding the user on "not found".
    if (versionParam !== 'latest' && deleted.includes(versionParam)) {
      setShowDeleteVersionModal(false);
      setSelectedVersions([]);
      nav({
        to: '/workflows/$workflowId/versions/$version',
        params: { workflowId, version: 'latest' },
      });
      return;
    }

    await refetch();

    if (failed.length > 0) {
      setDeleteVersionsError(
        t('version.deleteVersionsPartialError', {
          versions: failed.join(', '),
        }),
      );
      setSelectedVersions((prev) =>
        prev.filter((v) => failed.includes(v.version)),
      );
    } else {
      setShowDeleteVersionModal(false);
      setSelectedVersions([]);
    }
  };

  const versionColumnDefinitions = useMemo<
    TableProps.ColumnDefinition<WorkflowVersionSummary>[]
  >(() => {
    return [
      {
        id: 'version',
        header: t('version.versionColumn'),
        sortingField: 'version',
        cell: (item) => (
          <SpaceBetween size="xs" direction="horizontal">
            <Link
              onFollow={(e) => {
                e.preventDefault();
                nav({
                  to: '/workflows/$workflowId/versions/$version',
                  params: { workflowId, version: item.version },
                });
              }}
            >
              {item.version}
            </Link>
            {item.isLatest && (
              <Badge color="green">{t('version.latestBadge')}</Badge>
            )}
          </SpaceBetween>
        ),
      },
      {
        id: 'changeTitle',
        header: t('version.changeColumn'),
        cell: (item) => item.changeTitle || '-',
      },
      {
        id: 'createdAt',
        header: t('version.createdColumn'),
        sortingField: 'createdAt',
        cell: (item) => formatTimestamp(item.createdAt) || '-',
      },
      {
        id: 'createdBy',
        header: t('version.createdByColumn'),
        sortingField: 'createdBy',
        cell: (item) => item.createdBy || '-',
      },
    ];
  }, [workflowId, nav, t]);

  // Advanced section: a phase's input and output schemas side by side. Always
  // shows both headings (with an info message for unset ones), inside a
  // collapsible "Advanced" section — consistent with the workflow designer.
  const renderSchemas = useCallback(
    (inputSchema: unknown, outputSchema: unknown) => (
      <ExpandableSection
        variant="container"
        headerText={t('version.advancedSection')}
        headerDescription={t('version.advancedSectionDescription')}
        defaultExpanded={false}
      >
        <SchemaSection inputSchema={inputSchema} outputSchema={outputSchema} />
      </ExpandableSection>
    ),
    [t],
  );

  // Apply the active table sort. Default (no column) keeps the API order
  // (newest first). `version` sorts by semver, everything else lexically.
  const sortedVersions = useMemo(() => {
    const items = [...(data?.versions ?? [])];
    if (!sortingColumn) return items;
    const field = sortingColumn.sortingField as
      | keyof WorkflowVersionSummary
      | undefined;
    if (!field) return items;
    return items.sort((a, b) => {
      let cmp = 0;
      if (field === 'version') {
        cmp = compareSemver(a.version, b.version);
      } else if (field === 'createdAt') {
        cmp = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      } else {
        cmp = String(a[field] ?? '').localeCompare(String(b[field] ?? ''));
      }
      return sortingDescending ? -cmp : cmp;
    });
  }, [data?.versions, sortingColumn, sortingDescending]);

  if (isLoading) {
    return (
      <Box textAlign="center" padding="xxl">
        <Spinner size="large" />
      </Box>
    );
  }

  if (error || !data) {
    return (
      <ContentLayout
        header={<Header variant="h1">{t('version.notFoundTitle')}</Header>}
      >
        <Container>
          <Box textAlign="center" padding="xxl">
            <SpaceBetween size="m">
              <Box variant="p">
                {error?.message || t('version.notFoundMessage')}
              </Box>
              <Button onClick={() => nav({ to: '/workflows' })}>
                {t('version.backToWorkflows')}
              </Button>
            </SpaceBetween>
          </Box>
        </Container>
      </ContentLayout>
    );
  }

  const { workflow, versions, version: versionData } = data;

  // A version can be deleted unless it is the only remaining one.
  const isOnlyVersion = versions.length === 1;
  // At least one version must survive, so deleting the entire selection is
  // disallowed — the backend rejects removing the last version anyway.
  const allVersionsSelected =
    versions.length > 0 && selectedVersions.length >= versions.length;
  const deleteDisabled = selectedVersions.length === 0 || allVersionsSelected;

  return (
    <>
      {/* Delete Workflow Confirmation Modal */}
      <Modal
        visible={showDeleteWorkflowModal}
        onDismiss={() => setShowDeleteWorkflowModal(false)}
        header={t('version.deleteWorkflow')}
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button
                variant="link"
                onClick={() => setShowDeleteWorkflowModal(false)}
              >
                {t('version.cancel')}
              </Button>
              <Button
                variant="primary"
                onClick={() => deleteWorkflow.mutate({ workflowId })}
                loading={deleteWorkflow.isPending}
              >
                {t('version.delete')}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        <SpaceBetween size="m">
          <Box variant="p">
            {t('version.deleteWorkflowConfirm', { name: versionData.name })}
          </Box>
          <Alert type="warning">
            {t('version.deleteWorkflowWarning', { count: versions.length })}
          </Alert>
        </SpaceBetween>
      </Modal>

      {/* Delete Versions Confirmation Modal (multi-select) */}
      <Modal
        visible={showDeleteVersionModal}
        onDismiss={() => setShowDeleteVersionModal(false)}
        header={t('version.deleteVersionsTitle', {
          count: selectedVersions.length,
        })}
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button
                variant="link"
                onClick={() => setShowDeleteVersionModal(false)}
              >
                {t('version.cancel')}
              </Button>
              <Button
                variant="primary"
                onClick={confirmDeleteVersions}
                loading={isDeletingVersions}
              >
                {t('version.delete')}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        <SpaceBetween size="m">
          <Box variant="p">
            {t('version.deleteVersionsConfirm', {
              count: selectedVersions.length,
            })}
          </Box>
          <ul>
            {selectedVersions.map((item) => (
              <li key={item.version}>
                <strong>{item.version}</strong>
                {item.changeTitle ? ` — ${item.changeTitle}` : ''}
              </li>
            ))}
          </ul>
          {deleteVersionsError && (
            <Alert type="error">{deleteVersionsError}</Alert>
          )}
          <Alert type="warning">{t('version.deleteVersionWarning')}</Alert>
        </SpaceBetween>
      </Modal>

      <ContentLayout
        header={
          <Header
            variant="h1"
            description={versionData.description}
            actions={
              <SpaceBetween size="xs" direction="horizontal">
                <Button
                  variant="primary"
                  onClick={() =>
                    nav({
                      to: '/migrations/create',
                      search: {
                        workflowId,
                        version: actualVersion,
                      },
                    })
                  }
                >
                  {t('version.startMigration')}
                </Button>
                <Button
                  loading={cloneWorkflow.isPending}
                  onClick={() => {
                    if (!actualVersion) return;
                    cloneWorkflow.mutate(
                      { workflowId, version: actualVersion },
                      {
                        onSuccess: (result) => {
                          nav({
                            to: '/workflows/$workflowId/versions/$version',
                            params: {
                              workflowId: result.workflowId,
                              version: result.version,
                            },
                          });
                        },
                      },
                    );
                  }}
                >
                  {t('version.clone')}
                </Button>
                {!workflow.immutable && (
                  <Button
                    onClick={() =>
                      nav({
                        to: '/workflows/$workflowId/edit',
                        params: { workflowId },
                      })
                    }
                  >
                    {t('version.editButton')}
                  </Button>
                )}
                {!workflow.immutable && (
                  <Button onClick={() => setShowDeleteWorkflowModal(true)}>
                    {t('version.deleteButton')}
                  </Button>
                )}
              </SpaceBetween>
            }
          >
            {versionData.name}
            {workflow.engineName && (
              <>
                {' '}
                <Badge color="blue">{workflow.engineName}</Badge>
              </>
            )}
          </Header>
        }
      >
        <SpaceBetween size="l">
          {!isViewingLatest && (
            <Alert
              type="info"
              header={t('version.viewingOlderVersion')}
              action={
                <Button
                  onClick={() =>
                    nav({
                      to: '/workflows/$workflowId/versions/$version',
                      params: { workflowId, version: 'latest' },
                    })
                  }
                >
                  {t('version.viewLatestVersion', {
                    version: workflow.latestVersion,
                  })}
                </Button>
              }
            >
              {t('version.viewingVersionMessage', {
                current: actualVersion,
                latest: workflow.latestVersion,
              })}
            </Alert>
          )}

          <Tabs
            activeTabId={activeTab}
            onChange={({ detail }) => setActiveTab(detail.activeTabId)}
            tabs={[
              {
                id: 'details',
                label: t('version.detailsTab'),
                content: (
                  <SpaceBetween size="l">
                    <Container
                      header={
                        <Header variant="h2">
                          {t('version.workflowInformation')}
                        </Header>
                      }
                    >
                      {/* What the workflow is on the left, when it came to be
                          on the right. */}
                      <ColumnLayout columns={2} variant="text-grid">
                        <KeyValuePairs
                          items={[
                            {
                              label: t('version.name'),
                              value: versionData.name,
                            },
                            {
                              label: t('version.description'),
                              value: versionData.description || '-',
                            },
                            {
                              label: t('version.currentVersion'),
                              value: actualVersion || '-',
                            },
                            {
                              label: t('version.latestVersion'),
                              value: (
                                <Link
                                  onFollow={(e) => {
                                    e.preventDefault();
                                    nav({
                                      to: '/workflows/$workflowId/versions/$version',
                                      params: { workflowId, version: 'latest' },
                                    });
                                  }}
                                >
                                  {workflow.latestVersion}
                                  {isViewingLatest &&
                                    ` (${t('version.viewing')})`}
                                </Link>
                              ),
                            },
                          ]}
                        />
                        <KeyValuePairs
                          items={[
                            {
                              label: t('version.workflowCreated'),
                              value: new Date(
                                workflow.createdAt,
                              ).toLocaleString(),
                            },
                            {
                              label: t('version.versionCreated'),
                              value: new Date(
                                versionData.createdAt,
                              ).toLocaleString(),
                            },
                            {
                              label: t('version.versionCreatedBy'),
                              value: versionData.createdBy || '-',
                            },
                            {
                              label: t('version.tags'),
                              value: versionData.tags?.join(', ') || '-',
                            },
                          ]}
                        />
                      </ColumnLayout>
                    </Container>

                    {(versionData.changeTitle ||
                      versionData.changeDescription) && (
                      <Container
                        header={
                          <Header variant="h2">
                            {t('version.changeNotes')}
                          </Header>
                        }
                      >
                        <SpaceBetween size="s">
                          {versionData.changeTitle && (
                            <Box variant="h4">{versionData.changeTitle}</Box>
                          )}
                          {versionData.changeDescription && (
                            <Box variant="p">
                              {versionData.changeDescription}
                            </Box>
                          )}
                        </SpaceBetween>
                      </Container>
                    )}
                  </SpaceBetween>
                ),
              },
              {
                id: 'workflow',
                label: t('version.workflowTab'),
                content: (
                  <SpaceBetween size="l">
                    {isMigrationWorkflow && (
                      <Alert type="info">
                        {t('version.migrationWorkflowNote')}
                      </Alert>
                    )}
                    {/* No container heading: the tab is already named
                        "Preview", and the diagram speaks for itself. */}
                    <Container>
                      {isMigrationWorkflow ? (
                        <Tabs
                          activeTabId={bpmnSubTab}
                          onChange={({ detail }) =>
                            setBpmnSubTab(detail.activeTabId)
                          }
                          tabs={[
                            {
                              id: 'assessment',
                              label: t('version.assessmentWorkflow'),
                              content: (
                                <SpaceBetween size="l">
                                  <div style={{ height: `${previewHeight}px` }}>
                                    <XyBpmnViewer xml={versionData.xml} />
                                  </div>
                                  <div
                                    onMouseDown={onResizeMouseDown}
                                    style={resizeHandleStyle}
                                    title="Drag to resize"
                                  >
                                    <span style={resizeHandleIconStyle}>⋯</span>
                                  </div>
                                  {renderSchemas(
                                    versionData.inputSchema,
                                    versionData.outputSchema,
                                  )}
                                </SpaceBetween>
                              ),
                            },
                            {
                              id: 'execution',
                              label: t('version.executionWorkflow'),
                              content: (
                                <SpaceBetween size="l">
                                  <div style={{ height: `${previewHeight}px` }}>
                                    <XyBpmnViewer
                                      xml={executionData!.version.xml}
                                    />
                                  </div>
                                  <div
                                    onMouseDown={onResizeMouseDown}
                                    style={resizeHandleStyle}
                                    title="Drag to resize"
                                  >
                                    <span style={resizeHandleIconStyle}>⋯</span>
                                  </div>
                                  {renderSchemas(
                                    executionData!.version.inputSchema,
                                    executionData!.version.outputSchema,
                                  )}
                                </SpaceBetween>
                              ),
                            },
                          ]}
                        />
                      ) : (
                        <SpaceBetween size="l">
                          <div style={{ height: `${previewHeight}px` }}>
                            <XyBpmnViewer xml={versionData.xml} />
                          </div>
                          <div
                            onMouseDown={onResizeMouseDown}
                            style={resizeHandleStyle}
                            title="Drag to resize"
                          >
                            <span style={resizeHandleIconStyle}>⋯</span>
                          </div>
                          {renderSchemas(
                            versionData.inputSchema,
                            versionData.outputSchema,
                          )}
                        </SpaceBetween>
                      )}
                    </Container>
                  </SpaceBetween>
                ),
              },
              {
                id: 'versions',
                label: t('version.versionsTab', { count: versions.length }),
                content: (
                  <Table
                    header={
                      <Header
                        variant="h2"
                        counter={`(${versions.length})`}
                        actions={
                          <Button
                            disabled={deleteDisabled}
                            onClick={openDeleteVersionsModal}
                          >
                            {t('version.deleteSelected')}
                          </Button>
                        }
                      >
                        {t('version.versionHistory')}
                      </Header>
                    }
                    columnDefinitions={versionColumnDefinitions}
                    items={sortedVersions}
                    trackBy="version"
                    selectionType="multi"
                    selectedItems={selectedVersions}
                    onSelectionChange={({ detail }) =>
                      setSelectedVersions(
                        detail.selectedItems as WorkflowVersionSummary[],
                      )
                    }
                    isItemDisabled={() => isOnlyVersion}
                    sortingColumn={sortingColumn}
                    sortingDescending={sortingDescending}
                    onSortingChange={({ detail }) => {
                      setSortingColumn(detail.sortingColumn);
                      setSortingDescending(detail.isDescending ?? false);
                    }}
                    empty={
                      <Box textAlign="center" color="inherit">
                        <b>{t('version.noVersions')}</b>
                      </Box>
                    }
                  />
                ),
              },
            ]}
          />
        </SpaceBetween>
      </ContentLayout>
    </>
  );
}
