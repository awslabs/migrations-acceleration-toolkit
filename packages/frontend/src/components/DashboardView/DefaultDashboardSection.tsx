/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { Box, Container, Header, Spinner } from '@cloudscape-design/components';
import { useQuery } from '@tanstack/react-query';

import { useBackend } from '../../hooks/useBackend';
import { useReadGate } from '../../hooks/useCanCall';
import { DashboardView } from './index';
import type { Dashboard } from '../../routes/dashboards.helpers';

// Fetches a default dashboard (via listDashboards, filtered by source/sourceName)
// and renders the first match, optionally re-scoped. For embedding a platform or
// engine default in another page.
export function DefaultDashboardSection({
  source,
  sourceName,
  scope,
}: {
  source: 'platform' | 'engine';
  sourceName?: string;
  scope?: string;
}) {
  const api = useBackend();
  // Embedded in a migration and on an engine's page, where `listDashboards`' global
  // permission may not be held — so ask before reading rather than firing a request
  // that comes back refused. `useReadGate` rather than `useCanCall` because this region
  // renders an empty state: see its docblock for why that distinction matters.
  const gate = useReadGate();
  const shouldRead = gate.shouldRead('resources.listDashboards');

  const { data, isPending } = useQuery({
    ...api.resources.listDashboards.queryOptions({
      source,
      ...(sourceName ? { sourceNames: [sourceName] } : {}),
    }),
    enabled: shouldRead,
  });

  // Three states to tell apart, and only one of them is "there is no dashboard":
  // waiting on the permission answer, waiting on the read itself, and done. A disabled
  // query stays `isPending` forever, so that flag alone would wait for a caller who may
  // not read dashboards — hence the explicit `shouldRead` term.
  const loading = gate.waiting || (shouldRead && isPending);

  const entry = data?.dashboards[0];
  const dashboard: Dashboard | undefined = entry
    ? scope
      ? { ...entry.dashboard, scope }
      : entry.dashboard
    : undefined;

  return (
    <Container
      header={<Header variant="h2">{dashboard?.name ?? 'Dashboard'}</Header>}
    >
      {loading ? (
        <Box textAlign="center" padding="l">
          <Spinner />
        </Box>
      ) : dashboard ? (
        <DashboardView dashboard={dashboard} />
      ) : (
        <Box textAlign="center" color="text-status-inactive" padding="l">
          No dashboard available yet.
        </Box>
      )}
    </Container>
  );
}
