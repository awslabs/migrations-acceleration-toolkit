/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useMemo, useState } from 'react';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useMutation,
} from '@tanstack/react-query';
import { createTRPCContext } from '@trpc/tanstack-react-query';
import { createTRPCClient, httpLink } from '@trpc/client';
import Spinner from '@cloudscape-design/components/spinner';
import Alert from '@cloudscape-design/components/alert';
import Button from '@cloudscape-design/components/button';
import FormField from '@cloudscape-design/components/form-field';
import Textarea from '@cloudscape-design/components/textarea';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Box from '@cloudscape-design/components/box';
import type { AppRouter } from ':mat/engine-core-api';

interface ApproveExtensionParams {
  token: string;
  engineUrl: string;
}

const EngineCoreApiContext: ReturnType<typeof createTRPCContext<AppRouter>> =
  createTRPCContext<AppRouter>();

const useEngineCoreApi = EngineCoreApiContext.useTRPC;

const createEngineCoreApiClient = (engineUrl: string) => {
  return createTRPCClient<AppRouter>({
    links: [httpLink({ url: `${engineUrl}/api` })],
  });
};

const ApproveContent: React.FC<{ token: string }> = ({ token }) => {
  const api = useEngineCoreApi();
  const { data, isLoading, error, refetch } = useQuery(
    api.getApproveState.queryOptions({ token }),
  );

  const [message, setMessage] = useState('');

  const approveMutation = useMutation(
    api.submitApproval.mutationOptions({
      onSuccess: () => refetch(),
    }),
  );

  const rejectMutation = useMutation(
    api.submitApproval.mutationOptions({
      onSuccess: () => refetch(),
    }),
  );

  if (isLoading) {
    return <Spinner size="large" />;
  }

  if (error) {
    return (
      <Alert type="error" header="Error loading approval task">
        {error.message}
      </Alert>
    );
  }

  if (!data) {
    return (
      <Alert type="warning" header="No data found">
        No approval task found for this token.
      </Alert>
    );
  }

  // Already decided
  if (data.status !== 'pending') {
    return (
      <SpaceBetween size="s">
        <StatusIndicator
          type={data.status === 'approved' ? 'success' : 'error'}
        >
          {data.status === 'approved' ? 'Approved' : 'Rejected'}
        </StatusIndicator>
        {data.message && (
          <Box color="text-body-secondary" fontSize="body-s">
            {data.message}
          </Box>
        )}
        {data.decidedAt && (
          <Box color="text-body-secondary" fontSize="body-s">
            Decided at {new Date(data.decidedAt).toLocaleString()}
          </Box>
        )}
      </SpaceBetween>
    );
  }

  const isSubmitting = approveMutation.isPending || rejectMutation.isPending;

  return (
    <SpaceBetween size="m">
      <Box>
        <Box variant="h4">{data.title}</Box>
        {data.description && (
          <Box color="text-body-secondary">{data.description}</Box>
        )}
      </Box>

      <FormField
        label="Message"
        description="Enter a message for your decision"
      >
        <Textarea
          value={message}
          onChange={({ detail }) => setMessage(detail.value)}
          placeholder="Enter approval or rejection reason..."
          disabled={isSubmitting}
          rows={3}
        />
      </FormField>

      <SpaceBetween size="s" direction="horizontal">
        <Button
          variant="primary"
          onClick={() =>
            approveMutation.mutate({
              token,
              approved: true,
              message: message || 'Approved',
            })
          }
          loading={approveMutation.isPending}
          disabled={isSubmitting}
        >
          Approve
        </Button>
        <Button
          onClick={() =>
            rejectMutation.mutate({
              token,
              approved: false,
              message: message || 'Rejected',
            })
          }
          loading={rejectMutation.isPending}
          disabled={isSubmitting}
        >
          Reject
        </Button>
      </SpaceBetween>
    </SpaceBetween>
  );
};

const Approve: React.FC<{ params: ApproveExtensionParams }> = ({ params }) => {
  const { token, engineUrl } = params;

  const queryClient = useMemo(() => new QueryClient(), []);
  const trpcClient = useMemo(
    () => createEngineCoreApiClient(engineUrl),
    [engineUrl],
  );

  return (
    <QueryClientProvider client={queryClient}>
      <EngineCoreApiContext.TRPCProvider
        trpcClient={trpcClient}
        queryClient={queryClient}
      >
        <ApproveContent token={token} />
      </EngineCoreApiContext.TRPCProvider>
    </QueryClientProvider>
  );
};

export default Approve;
