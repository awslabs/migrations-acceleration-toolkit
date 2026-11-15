/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { createFileRoute, redirect } from '@tanstack/react-router';

export const Route = createFileRoute('/workflows/$workflowId/')({
  beforeLoad: async ({ params, context }) => {
    // Redirect to the latest version view
    // We'll fetch the workflow to get the latest version
    throw redirect({
      to: '/workflows/$workflowId/versions/$version',
      params: { workflowId: params.workflowId, version: 'latest' },
    });
  },
  component: () => null,
});
