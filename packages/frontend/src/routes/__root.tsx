/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { createRootRouteWithContext } from '@tanstack/react-router';
import AppLayout from '../components/AppLayout';
import NotFound from '../components/NotFound';
import { RouterProviderContext } from '../main';
import { Outlet } from '@tanstack/react-router';

export const Route = createRootRouteWithContext<RouterProviderContext>()({
  component: () => (
    <AppLayout>
      <Outlet />
    </AppLayout>
  ),
  // Unmatched paths otherwise render TanStack Router's bare "Not Found"
  // string with no styling or way back.
  notFoundComponent: NotFound,
});
