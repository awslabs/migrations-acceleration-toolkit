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
} from '@tanstack/react-query';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import Header from '@cloudscape-design/components/header';
import ProgressBar from '@cloudscape-design/components/progress-bar';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Spinner from '@cloudscape-design/components/spinner';

import {
  EngineDatabaseApiContext,
  createEngineDatabaseApiClient,
  useEngineDatabaseApi,
} from './api-client';
import IacCodeViewer, { type FileEntry } from './IacCodeViewer';

// ─── Progress Phase ──────────────────────────────────────────────────────────

const GeneratingPhase: React.FC<{
  token: string;
  engineUrl: string;
  onComplete: () => void;
}> = ({ token, engineUrl, onComplete }) => {
  const { t } = useTranslation('engine-database');
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState<string>('pending');
  const [message, setMessage] = useState<string>(
    t('generateIac.statusInitializing'),
  );

  // Subscriptions require the vanilla tRPC client (same pattern as ReviewAssessment)
  const trpcClientRef = useRef(
    useMemo(() => createEngineDatabaseApiClient(engineUrl), [engineUrl]),
  );

  useEffect(() => {
    const subscription = trpcClientRef.current.generateIac.progress.subscribe(
      { token },
      {
        onData: (data) => {
          setProgress(data.progress ?? 0);
          setStatus(data.status);
          setMessage(
            data.message ??
              getStatusMessage(data.status, data.progress ?? 0, t),
          );
          if (data.status === 'completed') {
            onComplete();
          }
        },
        onError: (err: unknown) => {
          console.error('[GenerateIac] Subscription error:', err);
          setStatus('failed');
          setMessage(t('generateIac.failedMessage'));
        },
        onComplete: () => {
          console.log('[GenerateIac] Subscription completed');
        },
      },
    );

    return () => {
      subscription.unsubscribe();
    };
  }, [token, onComplete]);

  return (
    <Container
      header={<Header variant="h2">{t('generateIac.generatingHeader')}</Header>}
    >
      <SpaceBetween size="l">
        <ProgressBar
          value={progress}
          label={t('generateIac.progressLabel')}
          description={message}
          status={status === 'failed' ? 'error' : 'in-progress'}
          resultText={
            status === 'failed'
              ? t('generateIac.generationFailed')
              : t('generateIac.generationComplete')
          }
        />
        {status === 'failed' && (
          <Alert type="error" header={t('generateIac.failedHeader')}>
            {message || t('generateIac.failedMessage')}
          </Alert>
        )}
      </SpaceBetween>
    </Container>
  );
};

function getStatusMessage(
  status: string,
  progress: number,
  t: (key: string) => string,
): string {
  if (status === 'pending') return t('generateIac.statusInitializing');
  if (status === 'failed') return t('generateIac.generationFailed');
  if (status === 'completed') return t('generateIac.generationComplete');
  if (progress < 20) return t('generateIac.statusLoadingData');
  if (progress < 80) return t('generateIac.statusGeneratingStacks');
  if (progress < 95) return t('generateIac.statusCreatingArchive');
  return t('generateIac.statusFinalizing');
}

// ─── Review Phase ────────────────────────────────────────────────────────────

const ReviewPhase: React.FC<{
  token: string;
  engineUrl: string;
}> = ({ token, engineUrl }) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const [selectedFile, setSelectedFile] = useState<string | null>(null);

  // Fetch file listing using the proper tRPC hook
  const filesQuery = useQuery({
    ...api.generateIac.getFiles.queryOptions({ token }),
  });

  const files = (filesQuery.data?.files ?? []) as FileEntry[];
  const projectName = filesQuery.data?.projectName ?? 'iac-project';

  // Fetch file content using the proper tRPC hook (enabled only when a file is selected)
  const fileContentQuery = useQuery({
    ...api.generateIac.getFileContent.queryOptions({
      token,
      filePath: selectedFile || '',
    }),
    enabled: !!selectedFile,
  });

  // Fetch download info using the proper tRPC hook
  const downloadQuery = useQuery({
    ...api.generateIac.getDownload.queryOptions({ token }),
  });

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

  // Auto-select first file
  useEffect(() => {
    if (!selectedFile && files.length > 0) {
      const firstFile = files.find((f: FileEntry) => !f.isDirectory);
      if (firstFile) {
        setSelectedFile(firstFile.path);
      }
    }
  }, [files, selectedFile]);

  const fileCount = files.filter((f: FileEntry) => !f.isDirectory).length;
  const fileContent = fileContentQuery.data?.content ?? '';
  const loadingFile = fileContentQuery.isLoading;

  return (
    <SpaceBetween size="m">
      <Container
        header={
          <Header
            variant="h2"
            description={t('generateIac.filesGenerated', {
              count: fileCount,
              project: projectName,
            })}
            actions={
              <Button
                variant="primary"
                iconName="download"
                onClick={handleDownload}
                disabled={!downloadQuery.data}
              >
                {t('generateIac.downloadZip')}
              </Button>
            }
          >
            <StatusIndicator type="success">
              {t('generateIac.completeStatus')}
            </StatusIndicator>
          </Header>
        }
      >
        <IacCodeViewer
          files={files}
          selectedFile={selectedFile}
          onSelectFile={setSelectedFile}
          fileContent={fileContent}
          loadingFile={loadingFile}
          editable={false}
        />
      </Container>
    </SpaceBetween>
  );
};

// ─── Main GenerateIac Content ────────────────────────────────────────────────

const GenerateIacContent: React.FC<{
  token: string;
  waveName?: string;
  waveId?: string;
  migrationId: string;
  engineUrl: string;
  navigate: (path: string) => void;
}> = ({ token, engineUrl }) => {
  const api = useEngineDatabaseApi();
  const [phase, setPhase] = useState<'loading' | 'generating' | 'review'>(
    'loading',
  );

  // Check initial state
  const stateQuery = useQuery({
    ...api.generateIac.getState.queryOptions({ token }),
    retry: false,
  });

  useEffect(() => {
    if (stateQuery.data) {
      const state = stateQuery.data as Record<string, unknown>;
      if (state.status === 'completed' && state.outputPath) {
        setPhase('review');
      } else {
        setPhase('generating');
      }
    } else if (stateQuery.isError) {
      setPhase('generating');
    }
  }, [stateQuery.data, stateQuery.isError]);

  const handleGenerationComplete = useCallback(() => {
    setPhase('review');
  }, []);

  return (
    <SpaceBetween size="m">
      {phase === 'loading' && (
        <Box textAlign="center" padding="l">
          <Spinner size="large" />
        </Box>
      )}

      {phase === 'generating' && (
        <GeneratingPhase
          token={token}
          engineUrl={engineUrl}
          onComplete={handleGenerationComplete}
        />
      )}

      {phase === 'review' && (
        <ReviewPhase token={token} engineUrl={engineUrl} />
      )}
    </SpaceBetween>
  );
};

// ─── Wrapper with providers ──────────────────────────────────────────────────

interface GenerateIacExtensionParams {
  token: string;
  engineUrl: string;
  migrationId: string;
  waveId?: string;
  waveName?: string;
  navigate: (path: string) => void;
}

const GenerateIac: React.FC<{ params: GenerateIacExtensionParams }> = ({
  params,
}) => {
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
        <GenerateIacContent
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

export default GenerateIac;
