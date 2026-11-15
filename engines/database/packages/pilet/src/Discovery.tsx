/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useCallback, useMemo, useState } from 'react';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import Spinner from '@cloudscape-design/components/spinner';
import Alert from '@cloudscape-design/components/alert';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown from '@cloudscape-design/components/button-dropdown';
import Box from '@cloudscape-design/components/box';
import SpaceBetween from '@cloudscape-design/components/space-between';
import FileUpload from '@cloudscape-design/components/file-upload';
import FormField from '@cloudscape-design/components/form-field';
import Modal from '@cloudscape-design/components/modal';
import Textarea from '@cloudscape-design/components/textarea';
import Container from '@cloudscape-design/components/container';
import Select from '@cloudscape-design/components/select';

import {
  METADATA_COLUMNS,
  detectSourceEngine,
  getInputColumnsForEngine,
  type InventoryRecord,
  type SourceEngine,
} from './inventory-fields';
import EditInventoryModal from './EditInventoryModal';
import UploadResultAlerts from './UploadResultAlerts';
import InventoryTable from './InventoryTable';
import { findUnresolvedConflicts } from './revision-history-utils';
import {
  EngineDatabaseApiContext,
  useEngineDatabaseApi,
  createEngineDatabaseApiClient,
} from './api-client';
import DbCollectorWizard, { type DbType } from './DbCollectorWizard';

// ─── Main Discovery Content ──────────────────────────────────────────────────

const DiscoveryContent: React.FC<{
  token: string;
  migrationId: string;
  engineUrl: string;
  navigate: (path: string) => void;
  openHelpPanel?: (content: React.ReactNode) => void;
}> = ({ token, migrationId, engineUrl, openHelpPanel }) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const queryClient = useQueryClient();
  const [selectedDbType, setSelectedDbType] = useState<DbType | null>(null);
  const [showCollector, setShowCollector] = useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [uploadComment, setUploadComment] = useState('');
  const [uploadCommentError, setUploadCommentError] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  // Rows the last upload left out, with why; the rest were imported.
  const [uploadWarnings, setUploadWarnings] = useState<string[] | null>(null);
  const [uploadRenamed, setUploadRenamed] = useState<string[] | null>(null);
  const [editSaveError, setEditSaveError] = useState<string | null>(null);
  const [pendingUploadFile, setPendingUploadFile] = useState<File | null>(null);
  const [showConflictAlert, setShowConflictAlert] = useState(false);

  // Load task state
  const taskStateQuery = useQuery(
    api.discovery.getState.queryOptions({ token }),
  );

  // Load inventory data (only when task has data)
  const inventoryQuery = useQuery({
    ...api.discovery.getInventory.queryOptions({ token }),
    enabled: !!taskStateQuery.data?.currentRevisionId,
    retry: false,
  });

  // Load revision history scoped to this activity so uploads from sibling
  // discovery activities in the same migration don't appear as prior edits.
  const activityId = taskStateQuery.data?.activityId;
  const revisionHistoryQuery = useQuery({
    ...api.discovery.getRevisionHistory.queryOptions({
      migrationId,
      activityId,
    }),
    enabled: !!taskStateQuery.data,
  });

  // Upload CSV mutation
  const uploadMutation = useMutation(
    api.discovery.uploadCsv.mutationOptions({
      onSuccess: (data) => {
        setUploadWarnings(data.warnings ?? null);
        setUploadRenamed(data.renamed ?? null);
        inventoryQuery.refetch();
        taskStateQuery.refetch();
        revisionHistoryQuery.refetch();
      },
      onError: (error: any) => {
        setUploadError(error.message);
      },
    }),
  );

  // Update record mutation
  const updateMutation = useMutation(
    api.discovery.updateRecord.mutationOptions({
      onSuccess: () => {
        setEditingIndex(null);
        inventoryQuery.refetch();
        taskStateQuery.refetch();
        revisionHistoryQuery.refetch();
      },
      onError: (error: any) => {
        console.error('Update failed:', error.message);
        setEditSaveError(error.message);
      },
    }),
  );

  // Submit mutation
  const submitMutation = useMutation(
    api.discovery.submit.mutationOptions({
      onSuccess: () => {
        taskStateQuery.refetch();
      },
      onError: (error: any) => {
        console.error('Submit failed:', error.message);
      },
    }),
  );

  const handleFileSelected = useCallback(
    (file: File) => {
      if (file.name.endsWith('.xlsx') || file.name.endsWith('.xls')) {
        setUploadError(t('discovery.xlsxNotSupported'));
        return;
      }
      setUploadError(null);
      setUploadWarnings(null);
      setUploadRenamed(null);
      setPendingUploadFile(file);
      // On the very first upload (no inventory data yet) prefill the comment
      // with "initial upload" so the user can accept it as-is; leave it blank
      // for every subsequent upload so a real reason must be provided.
      const isFirstUpload = (inventoryQuery.data?.records?.length ?? 0) === 0;
      setUploadComment(
        isFirstUpload ? t('discovery.initialUploadComment') : '',
      );
      setUploadCommentError('');
    },
    [t, inventoryQuery.data],
  );

  const handleConfirmUpload = useCallback(async () => {
    if (!pendingUploadFile) return;
    if (!uploadComment.trim()) {
      setUploadCommentError(t('discovery.uploadCommentRequired'));
      return;
    }
    setUploadCommentError('');
    setUploading(true);

    try {
      const csvContent = await pendingUploadFile.text();
      uploadMutation.mutate({
        token,
        csvContent,
        fileName: pendingUploadFile.name,
        comment: uploadComment,
      });
      setPendingUploadFile(null);
      setUploadComment('');
    } catch (error) {
      console.error('Upload error:', error);
    } finally {
      setUploading(false);
    }
  }, [pendingUploadFile, uploadComment, token, uploadMutation, t]);

  const handleFileInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) {
        handleFileSelected(file);
      }
      // Reset input so the same file can be re-selected
      e.target.value = '';
    },
    [handleFileSelected],
  );

  const triggerFileSelect = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleEditSave = useCallback(
    (record: InventoryRecord, comment: string) => {
      if (editingIndex === null) return;
      setEditSaveError(null);
      updateMutation.mutate({
        token,
        recordIndex: editingIndex,
        record: record as any,
        comment,
      });
    },
    [editingIndex, token, updateMutation],
  );

  const handleSubmit = useCallback(() => {
    // Check for unresolved conflicts before submitting
    if (revisionHistoryQuery.data) {
      const conflicts = findUnresolvedConflicts(revisionHistoryQuery.data);
      if (conflicts.length > 0) {
        setShowConflictAlert(true);
        return;
      }
    }
    submitMutation.mutate({ token });
  }, [token, submitMutation, revisionHistoryQuery.data]);

  const handleResolveConflict = useCallback(
    (fieldKey: string, recordIndex: number, resolvedValue: unknown) => {
      const records = (inventoryQuery.data?.records ?? []) as InventoryRecord[];
      const record = records[recordIndex];
      if (!record) return;
      const updated = { ...record, [fieldKey]: resolvedValue };
      updateMutation.mutate({
        token,
        recordIndex,
        record: updated as any,
        comment: 'Conflict resolved manually',
        resolvedField: fieldKey,
      });
    },
    [token, updateMutation, inventoryQuery.data],
  );

  // DB Collector wizard view
  if (showCollector && selectedDbType) {
    return (
      <DbCollectorWizard
        dbType={selectedDbType}
        token={token}
        engineUrl={engineUrl}
        migrationId={migrationId}
        onComplete={() => {
          setShowCollector(false);
          inventoryQuery.refetch();
          taskStateQuery.refetch();
        }}
        onCancel={() => setShowCollector(false)}
      />
    );
  }

  // Loading state
  if (taskStateQuery.isLoading) {
    return <Spinner size="large" />;
  }

  if (taskStateQuery.error) {
    return (
      <Alert type="error" header={t('common.errorLoadingTask')}>
        {taskStateQuery.error.message}
      </Alert>
    );
  }

  const taskState = taskStateQuery.data;
  if (!taskState) {
    return (
      <Alert type="warning" header={t('common.noTaskFound')}>
        {t('discovery.noTaskMessage')}
      </Alert>
    );
  }

  const isCompleted = taskState.status === 'completed';
  const records = inventoryQuery.data?.records ?? [];
  const hasData = records.length > 0;

  // Derive engine: loaded records win; otherwise use the workflow's engine
  // (passed from the BPMN task and stored in task state), then the collector
  // selection, finally defaulting to Oracle.
  const sourceEngine: SourceEngine =
    records.length > 0
      ? detectSourceEngine(records)
      : ((taskState.sourceEngine ??
          selectedDbType ??
          'oracle') as SourceEngine);

  // The collector can only usefully target the engine this workflow migrates
  // from, so offer that one rather than every engine the collector speaks. A
  // task state written without the workflow's engine (older tasks) falls back to
  // offering both. Note this uses the workflow's engine rather than the derived
  // `sourceEngine` above, whose Oracle default would silently narrow the choice.
  const dbTypeOptions = (['oracle', 'sqlserver'] as DbType[])
    .filter(
      (dbType) => !taskState.sourceEngine || taskState.sourceEngine === dbType,
    )
    .map((dbType) => ({
      value: dbType,
      label: t(`collector.dbTypes.${dbType}`),
    }));

  // Download a CSV artifact (blank template or field descriptions) for the
  // current workflow engine. Fetched from the engine so it always matches what
  // the upload parser accepts.
  const downloadCsvArtifact = async (
    fetcher: () => Promise<{ fileName: string; content: string }>,
  ) => {
    setUploadError(null);
    setUploadWarnings(null);
    setUploadRenamed(null);
    try {
      const { fileName, content } = await fetcher();
      const blob = new Blob([content], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : String(error));
    }
  };

  const handleDownloadTemplate = () =>
    downloadCsvArtifact(() =>
      queryClient.fetchQuery(
        api.discovery.getTemplate.queryOptions({ engine: sourceEngine }),
      ),
    );

  const handleDownloadTemplateDescription = () =>
    downloadCsvArtifact(() =>
      queryClient.fetchQuery(
        api.discovery.getTemplateDescription.queryOptions({
          engine: sourceEngine,
        }),
      ),
    );

  // Hidden file input for triggering file selection
  const hiddenFileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept=".csv,.xlsx,.xls"
      style={{ display: 'none' }}
      onChange={handleFileInputChange}
      data-testid="input-inventory-file"
    />
  );

  return (
    <SpaceBetween size="m">
      {!isCompleted && hiddenFileInput}
      {/* Show submitted status banner when task is completed */}
      {isCompleted && (
        <Alert type="success" header={t('discovery.inventorySubmitted')}>
          {t('discovery.inventorySubmittedMessage', {
            revision: taskState.submittedRevisionId?.slice(0, 8),
          })}
        </Alert>
      )}

      {uploadError && <Alert type="error">{uploadError}</Alert>}
      <UploadResultAlerts warnings={uploadWarnings} renamed={uploadRenamed} />

      <InventoryTable
        title={
          isCompleted
            ? t('discovery.discoverInventoryReadOnly')
            : t('discovery.discoverInventory')
        }
        records={records}
        loading={inventoryQuery.isLoading}
        openHelpPanel={openHelpPanel}
        onEditRecord={!isCompleted ? (idx) => setEditingIndex(idx) : undefined}
        visibleColumns={getInputColumnsForEngine(sourceEngine)}
        engineOverride={sourceEngine}
        revisionHistory={revisionHistoryQuery.data}
        onResolveConflict={!isCompleted ? handleResolveConflict : undefined}
        headerActions={
          !isCompleted && hasData ? (
            <SpaceBetween direction="horizontal" size="xs">
              <Select
                selectedOption={
                  selectedDbType
                    ? {
                        value: selectedDbType,
                        label: t(`collector.dbTypes.${selectedDbType}`),
                      }
                    : null
                }
                onChange={({ detail }) =>
                  setSelectedDbType(detail.selectedOption.value as DbType)
                }
                options={dbTypeOptions}
                placeholder={t('collector.selectDbType')}
              />
              <Button
                onClick={() => setShowCollector(true)}
                disabled={!selectedDbType}
              >
                {t('collector.startButtonExisting')}
              </Button>
              <ButtonDropdown
                items={[
                  {
                    id: 'template',
                    text: t('discovery.downloadTemplate'),
                    iconName: 'download',
                  },
                  {
                    id: 'description',
                    text: t('discovery.downloadTemplateDescription'),
                    iconName: 'download',
                  },
                ]}
                onItemClick={({ detail }) => {
                  if (detail.id === 'template') handleDownloadTemplate();
                  else if (detail.id === 'description')
                    handleDownloadTemplateDescription();
                }}
                data-testid="btn-download-templates"
              >
                {t('discovery.downloadTemplatesMenu')}
              </ButtonDropdown>
              <Button
                iconName="upload"
                onClick={triggerFileSelect}
                loading={uploading || uploadMutation.isPending}
                data-testid="btn-upload-csv"
              >
                {t('discovery.uploadCsv')}
              </Button>
              <Button
                variant="primary"
                onClick={handleSubmit}
                loading={submitMutation.isPending}
                data-testid="btn-submit-inventory"
              >
                {t('discovery.submitInventory')}
              </Button>
            </SpaceBetween>
          ) : undefined
        }
        emptyContent={
          !isCompleted ? (
            <Box textAlign="center" color="inherit" padding="l">
              <SpaceBetween size="m">
                <Box variant="p" color="inherit">
                  <b>{t('inventoryTable.noInventoryData')}</b>
                </Box>
                <Box variant="p" color="inherit">
                  {t('discovery.uploadPrompt')}
                </Box>
                <SpaceBetween size="xxs" alignItems="center">
                  <SpaceBetween direction="horizontal" size="l">
                    <Button
                      iconName="download"
                      variant="inline-link"
                      onClick={handleDownloadTemplate}
                      data-testid="btn-download-template"
                    >
                      {t('discovery.downloadTemplate')}
                    </Button>
                    <Button
                      iconName="download"
                      variant="inline-link"
                      onClick={handleDownloadTemplateDescription}
                      data-testid="btn-download-template-description"
                    >
                      {t('discovery.downloadTemplateDescription')}
                    </Button>
                  </SpaceBetween>
                </SpaceBetween>
                <FileUpload
                  onChange={({ detail }) => {
                    const file = detail.value[0];
                    if (file) {
                      handleFileSelected(file);
                    }
                  }}
                  value={[]}
                  i18nStrings={{
                    uploadButtonText: (e) =>
                      e
                        ? t('discovery.fileUpload.uploadButtonTextMultiple')
                        : t('discovery.fileUpload.uploadButtonText'),
                    dropzoneText: (e) =>
                      e
                        ? t('discovery.fileUpload.dropzoneTextMultiple')
                        : t('discovery.fileUpload.dropzoneText'),
                    removeFileAriaLabel: (e) =>
                      t('discovery.fileUpload.removeFileAriaLabel', {
                        index: e + 1,
                      }),
                    limitShowFewer: t('discovery.fileUpload.limitShowFewer'),
                    limitShowMore: t('discovery.fileUpload.limitShowMore'),
                    errorIconAriaLabel: t(
                      'discovery.fileUpload.errorIconAriaLabel',
                    ),
                  }}
                  showFileSize
                  tokenLimit={1}
                  accept=".csv,.xlsx,.xls"
                  constraintText={t('discovery.supportedFormats')}
                />
                <Box
                  textAlign="center"
                  variant="p"
                  color="text-body-secondary"
                  padding="s"
                >
                  {t('oracleCollector.separator')}
                </Box>
                <Container>
                  <SpaceBetween size="s" alignItems="center">
                    <Box variant="p" textAlign="center">
                      {t('collector.startDescription')}
                    </Box>
                    <SpaceBetween direction="horizontal" size="xs">
                      <Select
                        selectedOption={
                          selectedDbType
                            ? {
                                value: selectedDbType,
                                label: t(`collector.dbTypes.${selectedDbType}`),
                              }
                            : null
                        }
                        onChange={({ detail }) =>
                          setSelectedDbType(
                            detail.selectedOption.value as DbType,
                          )
                        }
                        options={dbTypeOptions}
                        placeholder={t('collector.selectDbType')}
                      />
                      <Button
                        variant="primary"
                        onClick={() => setShowCollector(true)}
                        disabled={!selectedDbType}
                      >
                        {t('collector.startButton')}
                      </Button>
                    </SpaceBetween>
                  </SpaceBetween>
                </Container>
              </SpaceBetween>
            </Box>
          ) : undefined
        }
      />

      {!isCompleted && (
        <Modal
          visible={pendingUploadFile !== null}
          onDismiss={() => {
            setPendingUploadFile(null);
            setUploadComment('');
            setUploadCommentError('');
          }}
          header={t('discovery.uploadCsvComment')}
          data-testid="modal-upload-comment"
          footer={
            <Box float="right">
              <SpaceBetween direction="horizontal" size="xs">
                <Button
                  variant="link"
                  onClick={() => {
                    setPendingUploadFile(null);
                    setUploadComment('');
                    setUploadCommentError('');
                  }}
                >
                  {t('common.cancel')}
                </Button>
                <Button
                  variant="primary"
                  onClick={handleConfirmUpload}
                  loading={uploading || uploadMutation.isPending}
                  data-testid="btn-upload-confirm"
                >
                  {t('discovery.uploadCsv')}
                </Button>
              </SpaceBetween>
            </Box>
          }
        >
          <SpaceBetween size="m">
            <Box>
              {t('discovery.uploadingFile', {
                fileName: pendingUploadFile?.name ?? '',
              })}
            </Box>
            <FormField
              label={t('discovery.uploadCommentLabel')}
              description={t('discovery.uploadCommentDescription')}
              errorText={uploadCommentError || undefined}
            >
              <Textarea
                value={uploadComment}
                onChange={({ detail }) => {
                  setUploadComment(detail.value);
                  if (uploadCommentError && detail.value.trim()) {
                    setUploadCommentError('');
                  }
                }}
                placeholder={t('discovery.uploadCommentPlaceholder')}
                rows={3}
                data-testid="input-upload-comment"
              />
            </FormField>
          </SpaceBetween>
        </Modal>
      )}

      {!isCompleted && (
        <EditInventoryModal
          visible={editingIndex !== null}
          record={editingIndex !== null ? records[editingIndex] : null}
          editableFields={[
            ...getInputColumnsForEngine(sourceEngine),
            ...METADATA_COLUMNS,
          ]}
          sourceEngine={sourceEngine}
          header={t('editModal.defaultHeader')}
          onDismiss={() => {
            setEditingIndex(null);
            setEditSaveError(null);
          }}
          onSave={handleEditSave}
          saving={updateMutation.isPending}
          revisionHistory={revisionHistoryQuery.data}
          recordIndex={editingIndex ?? undefined}
          onResolveConflict={handleResolveConflict}
          saveError={editSaveError}
        />
      )}

      <Modal
        visible={showConflictAlert}
        onDismiss={() => setShowConflictAlert(false)}
        header={t('discovery.conflictAlertHeader')}
        footer={
          <Box float="right">
            <Button
              variant="primary"
              onClick={() => setShowConflictAlert(false)}
            >
              {t('common.close')}
            </Button>
          </Box>
        }
      >
        <Alert type="warning">{t('discovery.conflictAlertMessage')}</Alert>
      </Modal>
    </SpaceBetween>
  );
};

// ─── Wrapper with providers ──────────────────────────────────────────────────

interface DiscoveryExtensionParams {
  token: string;
  engineUrl: string;
  migrationId: string;
  navigate: (path: string) => void;
  /**
   * Shows the given content in the platform's info drawer. Supplied by the
   * shell; absent on shells that predate it, in which case the contextual-help
   * icons are simply not offered.
   */
  openHelpPanel?: (content: React.ReactNode) => void;
}

const Discovery: React.FC<{ params: DiscoveryExtensionParams }> = ({
  params,
}) => {
  const { token, engineUrl, migrationId, navigate, openHelpPanel } = params;

  const queryClient = useMemo(() => new QueryClient(), []);
  const trpcClient = useMemo(
    () => createEngineDatabaseApiClient(engineUrl),
    [engineUrl],
  );

  return (
    <QueryClientProvider client={queryClient}>
      <EngineDatabaseApiContext.TRPCProvider
        trpcClient={trpcClient}
        queryClient={queryClient}
      >
        <DiscoveryContent
          token={token}
          migrationId={migrationId}
          engineUrl={engineUrl}
          navigate={navigate}
          openHelpPanel={openHelpPanel}
        />
      </EngineDatabaseApiContext.TRPCProvider>
    </QueryClientProvider>
  );
};

export default Discovery;
