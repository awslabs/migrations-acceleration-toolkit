/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { readEngines } from '../container-manager.js';
import type {
  Dashboard,
  DefaultDashboard,
  ListDashboardsInput,
} from '../../schema/metrics.js';

// The platform default dashboard: engine-agnostic, so it uses only Platform
// dimensions and works across every migration and engine.
const PLATFORM_DASHBOARD: Dashboard = {
  name: 'Platform overview',
  scope: 'global',
  widgets: [
    {
      title: 'Resources by status',
      view: 'bar',
      width: 2,
      metrics: [
        ['Resources/Platform', 'Resource', 'Count', { GroupBy: 'status' }],
      ],
    },
    {
      title: 'Resources by engine',
      view: 'pie',
      width: 2,
      metrics: [
        ['Resources/Platform', 'Resource', 'Count', { GroupBy: 'engine_name' }],
      ],
    },
    {
      title: 'Resources by type',
      view: 'pie',
      width: 2,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'resource_type' },
        ],
      ],
    },
    {
      title: 'Resource type over time',
      view: 'timeSeries',
      width: 2,
      timeRange: { from: '-P30D' },
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'resource_type', Mode: 'occupancy' },
        ],
      ],
    },
    {
      title: 'Status over time',
      view: 'timeSeries',
      width: 4,
      timeRange: { from: '-P30D' },
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'status', Mode: 'occupancy' },
        ],
      ],
    },
  ],
};

// The platform default plus every discovered engine's shipped default, filtered
// by source/sourceNames when requested.
export function listDefaultDashboards(
  input: ListDashboardsInput,
): DefaultDashboard[] {
  const all: DefaultDashboard[] = [
    { source: 'platform', dashboard: PLATFORM_DASHBOARD },
  ];

  for (const engine of readEngines()) {
    if (engine.engineMetadataName && engine.defaultDashboard) {
      all.push({
        source: 'engine',
        sourceName: engine.engineMetadataName,
        dashboard: engine.defaultDashboard,
      });
    }
  }

  return all.filter((entry) => {
    if (input.source && entry.source !== input.source) return false;
    if (
      input.sourceNames &&
      !input.sourceNames.includes(entry.sourceName ?? '')
    )
      return false;
    return true;
  });
}
