/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, {
  useMemo,
  useState,
  useCallback,
  useEffect,
  useRef,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useMutation,
} from '@tanstack/react-query';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Spinner from '@cloudscape-design/components/spinner';
import Modal from '@cloudscape-design/components/modal';
import Tabs from '@cloudscape-design/components/tabs';

import {
  EngineDatabaseApiContext,
  createEngineDatabaseApiClient,
  useEngineDatabaseApi,
} from './api-client';
import IacCodeViewer, { type FileEntry } from './IacCodeViewer';
import ArchitectureDiagram from './ArchitectureDiagram';

// ─── Agent Side Panel ────────────────────────────────────────────────────────

const AgentSidePanel: React.FC<{
  agentOutput: string;
  agentStatus: 'idle' | 'running' | 'completed' | 'failed';
  onClose: () => void;
}> = ({ agentOutput, agentStatus, onClose }) => {
  const { t } = useTranslation('engine-database');
  const outputRef = useRef<HTMLPreElement>(null);

  // Auto-scroll to bottom as new output arrives
  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [agentOutput]);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: '500px',
        borderLeft: '1px solid #e9ebed',
        paddingLeft: '16px',
      }}
    >
      {/* Header with close button */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '12px',
        }}
      >
        <SpaceBetween direction="horizontal" size="xs">
          {agentStatus === 'running' && <Spinner size="normal" />}
          <StatusIndicator
            type={
              agentStatus === 'running'
                ? 'in-progress'
                : agentStatus === 'completed'
                  ? 'success'
                  : 'error'
            }
          >
            {agentStatus === 'running'
              ? t('reviewRefineIac.agentWorking')
              : agentStatus === 'completed'
                ? t('reviewRefineIac.agentComplete')
                : t('reviewRefineIac.agentError')}
          </StatusIndicator>
        </SpaceBetween>
        <Button
          variant="icon"
          iconName="close"
          onClick={onClose}
          disabled={agentStatus === 'running'}
          ariaLabel={t('reviewRefineIac.closeAgentPanel')}
        />
      </div>

      {/* Agent output */}
      <div style={{ flex: 1, minHeight: 0 }}>
        <pre
          ref={outputRef}
          style={{
            height: '100%',
            maxHeight: '550px',
            overflowY: 'auto',
            backgroundColor: '#1a1a2e',
            color: '#e0e0e0',
            padding: '12px',
            borderRadius: '8px',
            fontSize: '12px',
            lineHeight: '1.4',
            fontFamily: 'Monaco, Menlo, "Ubuntu Mono", monospace',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            margin: 0,
          }}
        >
          {agentOutput || t('reviewRefineIac.waitingForAgent')}
        </pre>
      </div>
    </div>
  );
};

// ─── Main ReviewRefineIac Content ────────────────────────────────────────────

const ReviewRefineIacContent: React.FC<{
  token: string;
  migrationId: string;
  engineUrl: string;
  waveId?: string;
  waveName?: string;
  navigate: (path: string) => void;
}> = ({ token, engineUrl }) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [showSubmitConfirm, setShowSubmitConfirm] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);

  // Agent state
  const [showAgentPanel, setShowAgentPanel] = useState(false);
  const [agentTaskId, setAgentTaskId] = useState<string | null>(null);
  const [agentStatus, setAgentStatus] = useState<
    'idle' | 'running' | 'completed' | 'failed'
  >('idle');
  const [agentOutput, setAgentOutput] = useState('');

  // ─── Queries ────────────────────────────────────────────────────────────────

  const stateQuery = useQuery({
    ...api.reviewRefineIac.getState.queryOptions({ token }),
    retry: 10,
    retryDelay: 2000,
    // Always poll to detect externally-triggered agent tasks (e.g. via MCP)
    // and to update the UI when the task state changes
    refetchInterval: 3000,
  });

  // Detect externally-triggered agent tasks (e.g. via MCP tool invocation)
  useEffect(() => {
    const taskData = stateQuery.data;
    if (!taskData) return;
    if (!taskData.activeAgentTaskId) return;
    // Skip if we already know about this agent task
    if (taskData.activeAgentTaskId === agentTaskId) return;

    console.log(
      `[ReviewRefineIaC] Detected external agent task: ${taskData.activeAgentTaskId}, status: ${taskData.activeAgentStatus}`,
    );

    if (taskData.activeAgentStatus === 'running') {
      // Agent is currently running — subscribe to its progress
      setAgentTaskId(taskData.activeAgentTaskId);
      setAgentStatus('running');
      setAgentOutput('');
      setShowAgentPanel(true);
    } else if (
      taskData.activeAgentStatus === 'completed' ||
      taskData.activeAgentStatus === 'failed'
    ) {
      // Agent already finished — show the panel and subscribe to get buffered output
      setAgentTaskId(taskData.activeAgentTaskId);
      setAgentStatus('running'); // Set to running so subscription connects, it will immediately get buffered output + terminal status
      setAgentOutput('');
      setShowAgentPanel(true);
    }
  }, [stateQuery.data, agentTaskId]);

  const filesQuery = useQuery({
    ...api.reviewRefineIac.getFiles.queryOptions({ token }),
    enabled: !!stateQuery.data,
  });

  const files = (filesQuery.data?.files ?? []) as FileEntry[];
  const projectName = filesQuery.data?.projectName ?? 'iac-refined';

  const fileContentQuery = useQuery({
    ...api.reviewRefineIac.getFileContent.queryOptions({
      token,
      filePath: selectedFile || '',
    }),
    enabled: !!selectedFile,
  });

  const downloadQuery = useQuery({
    ...api.reviewRefineIac.getDownload.queryOptions({ token }),
    enabled: !!stateQuery.data,
  });

  // ─── Agent Status Polling ───────────────────────────────────────────────────

  // Poll the agent status endpoint via HTTP every second while agent is running.
  // This reads from disk-based storage, so it works across the MCP and API server processes.
  const agentStatusQuery = useQuery({
    ...api.reviewRefineIac.getAgentRefineStatus.queryOptions({
      token,
      agentTaskId: agentTaskId ?? '',
    }),
    enabled: !!agentTaskId && agentStatus === 'running',
    refetchInterval: 1000,
    retry: false, // Don't retry on NOT_FOUND — the task may not exist yet
  });

  // React to agent status changes from polling
  useEffect(() => {
    const data = agentStatusQuery.data;
    if (!data) return;

    // Update the output text from the accumulated buffer on disk
    if (data.output !== undefined) {
      setAgentOutput(data.output);
    }

    // Handle terminal states
    if (data.status === 'completed') {
      setAgentStatus('completed');
      // Reload file tree and file content after agent completes
      filesQuery.refetch();
      if (selectedFile) {
        fileContentQuery.refetch();
      }
      downloadQuery.refetch();
    } else if (data.status === 'failed') {
      setAgentStatus('failed');
    }
  }, [agentStatusQuery.data]);

  // ─── Mutations ──────────────────────────────────────────────────────────────

  const updateFileMutation = useMutation(
    api.reviewRefineIac.updateFile.mutationOptions({
      onSuccess: () => {
        fileContentQuery.refetch();
      },
      onError: (err: any) => {
        console.error('[ReviewRefineIaC] Failed to save file:', err);
      },
    }),
  );

  const resetMutation = useMutation(
    api.reviewRefineIac.reset.mutationOptions({
      onSuccess: () => {
        setShowResetConfirm(false);
        setSelectedFile(null);
        filesQuery.refetch();
        // Clear agent state on reset
        setAgentTaskId(null);
        setAgentStatus('idle');
        setAgentOutput('');
        setShowAgentPanel(false);
      },
      onError: (err: any) => {
        console.error('[ReviewRefineIaC] Failed to reset:', err);
        setShowResetConfirm(false);
      },
    }),
  );

  const submitMutation = useMutation(
    api.reviewRefineIac.submit.mutationOptions({
      onSuccess: () => {
        setShowSubmitConfirm(false);
        setIsSubmitted(true);
        stateQuery.refetch();
      },
      onError: (err: any) => {
        console.error('[ReviewRefineIaC] Failed to submit:', err);
        setShowSubmitConfirm(false);
      },
    }),
  );

  // ─── Handlers ───────────────────────────────────────────────────────────────

  const handleSaveFile = useCallback(
    (filePath: string, content: string) => {
      updateFileMutation.mutate({ token, filePath, content });
    },
    [token, updateFileMutation],
  );

  const handleDownload = useCallback(() => {
    if (downloadQuery.data?.archiveUrl) {
      const downloadUrl = `${engineUrl}${downloadQuery.data.archiveUrl}`;
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = downloadQuery.data.fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  }, [downloadQuery.data, engineUrl]);

  const handleReset = useCallback(() => {
    resetMutation.mutate({ token });
  }, [token, resetMutation]);

  const handleSubmit = useCallback(() => {
    submitMutation.mutate({ token, approved: true });
  }, [token, submitMutation]);

  const handleCloseAgentPanel = useCallback(() => {
    if (agentStatus !== 'running') {
      setShowAgentPanel(false);
    }
  }, [agentStatus]);

  // ─── Auto-select first file ──────────────────────────────────────────────────

  useEffect(() => {
    if (!selectedFile && files.length > 0) {
      const firstFile = files.find((f: FileEntry) => !f.isDirectory);
      if (firstFile) {
        setSelectedFile(firstFile.path);
      }
    }
  }, [files, selectedFile]);

  // ─── Loading / Error states ──────────────────────────────────────────────────

  if (stateQuery.isLoading) {
    return (
      <Box textAlign="center" padding="l">
        <Spinner size="large" />
      </Box>
    );
  }

  if (stateQuery.isError) {
    return (
      <Alert type="error" header={t('common.errorLoadingTask')}>
        {t('reviewRefineIac.errorLoadingTask')}
      </Alert>
    );
  }

  const taskState = stateQuery.data;
  const isCompleted = taskState?.status === 'completed' || isSubmitted;
  const isAgentRunning = agentStatus === 'running';
  const fileCount = files.filter((f: FileEntry) => !f.isDirectory).length;
  const fileContent = fileContentQuery.data?.content ?? '';
  const loadingFile = fileContentQuery.isLoading;

  return (
    <SpaceBetween size="m">
      {isCompleted && (
        <Alert type="success" header={t('common.reviewSubmitted')}>
          {t('reviewRefineIac.submittedMessage')}
        </Alert>
      )}

      {!isCompleted && !isAgentRunning && (
        <Alert type="info" header={t('reviewRefineIac.tipHeader')}>
          {t('reviewRefineIac.tipMessage')}
        </Alert>
      )}

      <Container
        header={
          <Header
            variant="h2"
            description={
              isAgentRunning
                ? t('reviewRefineIac.agentModifyingFiles')
                : t('reviewRefineIac.filesDescription', {
                    count: fileCount,
                    project: projectName,
                  })
            }
            actions={
              !isCompleted ? (
                <SpaceBetween direction="horizontal" size="xs">
                  <Button
                    variant="normal"
                    iconName="undo"
                    onClick={() => setShowResetConfirm(true)}
                    loading={resetMutation.isPending}
                    disabled={isAgentRunning}
                  >
                    {t('reviewRefineIac.resetToOriginal')}
                  </Button>
                  <Button
                    variant="normal"
                    iconName="download"
                    onClick={handleDownload}
                    disabled={!downloadQuery.data || isAgentRunning}
                  >
                    {t('generateIac.downloadZip')}
                  </Button>
                  <Button
                    variant="primary"
                    onClick={() => setShowSubmitConfirm(true)}
                    loading={submitMutation.isPending}
                    disabled={isAgentRunning}
                  >
                    {t('common.submit')}
                  </Button>
                </SpaceBetween>
              ) : (
                <Button
                  variant="normal"
                  iconName="download"
                  onClick={handleDownload}
                  disabled={!downloadQuery.data}
                >
                  {t('generateIac.downloadZip')}
                </Button>
              )
            }
          >
            <StatusIndicator type={isAgentRunning ? 'in-progress' : 'success'}>
              {t('reviewRefineIac.reviewRefineIac')}
            </StatusIndicator>
          </Header>
        }
      >
        <Tabs
          tabs={[
            {
              id: 'code',
              label: t('reviewRefineIac.tabs.code'),
              content: (
                <div style={{ display: 'flex', gap: '16px' }}>
                  <div
                    style={{
                      flex: showAgentPanel ? '1 1 60%' : '1 1 100%',
                      opacity: isAgentRunning ? 0.5 : 1,
                      pointerEvents: isAgentRunning ? 'none' : 'auto',
                      transition: 'opacity 0.3s ease, flex 0.3s ease',
                      minWidth: 0,
                    }}
                  >
                    <IacCodeViewer
                      files={files}
                      selectedFile={selectedFile}
                      onSelectFile={setSelectedFile}
                      fileContent={fileContent}
                      loadingFile={loadingFile}
                      editable={!isCompleted && !isAgentRunning}
                      onSaveFile={handleSaveFile}
                      savingFile={updateFileMutation.isPending}
                    />
                  </div>
                  {showAgentPanel && (
                    <div
                      style={{
                        flex: '0 0 40%',
                        maxWidth: '40%',
                        transition: 'all 0.3s ease',
                      }}
                    >
                      <AgentSidePanel
                        agentOutput={agentOutput}
                        agentStatus={agentStatus}
                        onClose={handleCloseAgentPanel}
                      />
                    </div>
                  )}
                </div>
              ),
            },
            {
              id: 'architecture',
              label: t('reviewRefineIac.tabs.architecture'),
              content: <ArchitectureDiagram files={files} />,
            },
          ]}
        />
      </Container>

      {/* Reset Confirmation Modal */}
      <Modal
        visible={showResetConfirm}
        onDismiss={() => setShowResetConfirm(false)}
        header={t('reviewRefineIac.resetConfirmHeader')}
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="link" onClick={() => setShowResetConfirm(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="primary"
                onClick={handleReset}
                loading={resetMutation.isPending}
              >
                {t('common.reset')}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        {t('reviewRefineIac.resetConfirmMessage')}
      </Modal>

      {/* Submit Confirmation Modal */}
      <Modal
        visible={showSubmitConfirm}
        onDismiss={() => setShowSubmitConfirm(false)}
        header={t('reviewRefineIac.submitConfirmHeader')}
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button
                variant="link"
                onClick={() => setShowSubmitConfirm(false)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                variant="primary"
                onClick={handleSubmit}
                loading={submitMutation.isPending}
              >
                {t('common.submit')}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        {t('reviewRefineIac.submitConfirmMessage')}
      </Modal>
    </SpaceBetween>
  );
};

// ─── Wrapper with providers ──────────────────────────────────────────────────

interface ReviewRefineIacExtensionParams {
  token: string;
  engineUrl: string;
  migrationId: string;
  waveId?: string;
  waveName?: string;
  navigate: (path: string) => void;
}

const ReviewRefineIac: React.FC<{
  params: ReviewRefineIacExtensionParams;
}> = ({ params }) => {
  const { token, engineUrl, migrationId, waveId, waveName, navigate } = params;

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
        <ReviewRefineIacContent
          key={token}
          token={token}
          migrationId={migrationId}
          engineUrl={engineUrl}
          waveId={waveId}
          waveName={waveName}
          navigate={navigate}
        />
      </EngineDatabaseApiContext.TRPCProvider>
    </QueryClientProvider>
  );
};

export default ReviewRefineIac;
