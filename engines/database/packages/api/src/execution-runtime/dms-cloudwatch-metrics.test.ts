/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockCwSend } = vi.hoisted(() => ({ mockCwSend: vi.fn() }));
vi.mock('@aws-sdk/client-cloudwatch', () => ({
  CloudWatchClient: vi.fn().mockImplementation(function () {
    return { send: mockCwSend };
  }),
  GetMetricDataCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'GetMetricData', input };
  }),
}));

import {
  getDmsCdcLagWindow,
  getDmsCdcMetrics,
} from './dms-cloudwatch-metrics.js';

const CREDENTIALS = (async () => ({
  accessKeyId: 'a',
  secretAccessKey: 'b',
})) as never;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('getDmsCdcMetrics', () => {
  it('returns lag and combined pending changes from the latest data points', async () => {
    mockCwSend.mockResolvedValue({
      MetricDataResults: [
        { Id: 'cdcLatencyTarget', Values: [2] },
        { Id: 'cdcChangesMemorySource', Values: [0] },
        { Id: 'cdcChangesDiskSource', Values: [0] },
      ],
    });

    const result = await getDmsCdcMetrics(
      'my-replication-instance',
      'my-replication-task',
      CREDENTIALS,
      'us-east-1',
    );

    expect(result).toEqual({ cdcLagSeconds: 2, pendingChangesCount: 0 });
  });

  it('sums memory and disk pending changes', async () => {
    mockCwSend.mockResolvedValue({
      MetricDataResults: [
        { Id: 'cdcLatencyTarget', Values: [5] },
        { Id: 'cdcChangesMemorySource', Values: [3] },
        { Id: 'cdcChangesDiskSource', Values: [7] },
      ],
    });

    const result = await getDmsCdcMetrics(
      'my-replication-instance',
      'my-replication-task',
      CREDENTIALS,
      'us-east-1',
    );

    expect(result.pendingChangesCount).toBe(10);
  });

  it('returns null for metrics with no recent data points', async () => {
    mockCwSend.mockResolvedValue({
      MetricDataResults: [
        { Id: 'cdcLatencyTarget', Values: [] },
        { Id: 'cdcChangesMemorySource', Values: [] },
        { Id: 'cdcChangesDiskSource', Values: [] },
      ],
    });

    const result = await getDmsCdcMetrics(
      'my-replication-instance',
      'my-replication-task',
      CREDENTIALS,
      'us-east-1',
    );

    expect(result).toEqual({ cdcLagSeconds: null, pendingChangesCount: null });
  });

  it('scopes the query to the given replication instance/task dimensions', async () => {
    mockCwSend.mockResolvedValue({ MetricDataResults: [] });

    await getDmsCdcMetrics(
      'my-replication-instance',
      'my-replication-task',
      CREDENTIALS,
      'us-east-1',
    );

    const command = mockCwSend.mock.calls[0][0];
    const dimensions =
      command.input.MetricDataQueries[0].MetricStat.Metric.Dimensions;
    expect(dimensions).toEqual([
      {
        Name: 'ReplicationInstanceIdentifier',
        Value: 'my-replication-instance',
      },
      { Name: 'ReplicationTaskIdentifier', Value: 'my-replication-task' },
    ]);
  });
});

describe('getDmsCdcLagWindow', () => {
  const NOW = new Date('2026-10-05T12:00:00.000Z');
  const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60 * 1000);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('queries per-minute Maximum of CDCLatencyTarget over the window', async () => {
    mockCwSend.mockResolvedValue({ MetricDataResults: [] });

    await getDmsCdcLagWindow(
      'my-replication-instance',
      'my-replication-task',
      CREDENTIALS,
      'us-east-1',
      15,
    );

    const { input } = mockCwSend.mock.calls[0][0];
    expect(input.StartTime).toEqual(minutesAgo(15));
    expect(input.EndTime).toEqual(NOW);
    expect(input.MetricDataQueries).toHaveLength(1);
    expect(input.MetricDataQueries[0].MetricStat).toMatchObject({
      Metric: { Namespace: 'AWS/DMS', MetricName: 'CDCLatencyTarget' },
      Period: 60,
      Stat: 'Maximum',
    });
  });

  it('returns the highest value in the window, not the latest', async () => {
    mockCwSend.mockResolvedValue({
      MetricDataResults: [
        {
          Id: 'cdcLatencyTargetMax',
          Values: [3, 90, 2],
          Timestamps: [minutesAgo(1), minutesAgo(5), minutesAgo(10)],
        },
      ],
    });

    const result = await getDmsCdcLagWindow(
      'i',
      't',
      CREDENTIALS,
      'us-east-1',
      10,
    );

    expect(result).toEqual({ maxLagSeconds: 90, coversWindow: true });
  });

  it('reports the window as not covered when data starts partway through it', async () => {
    mockCwSend.mockResolvedValue({
      MetricDataResults: [
        {
          Id: 'cdcLatencyTargetMax',
          Values: [1, 1],
          Timestamps: [minutesAgo(1), minutesAgo(3)],
        },
      ],
    });

    const result = await getDmsCdcLagWindow(
      'i',
      't',
      CREDENTIALS,
      'us-east-1',
      10,
    );

    expect(result).toEqual({ maxLagSeconds: 1, coversWindow: false });
  });

  it('returns null when the window holds no data point', async () => {
    mockCwSend.mockResolvedValue({
      MetricDataResults: [{ Id: 'cdcLatencyTargetMax', Values: [] }],
    });

    const result = await getDmsCdcLagWindow(
      'i',
      't',
      CREDENTIALS,
      'us-east-1',
      10,
    );

    expect(result).toEqual({ maxLagSeconds: null, coversWindow: false });
  });
});
