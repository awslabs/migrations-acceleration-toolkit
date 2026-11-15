/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import type { AwsCredentialIdentityProvider } from '@smithy/types';
import { awsClientConfig } from './aws-client-config.js';

/**
 * Reads AWS DMS's own CloudWatch replication-task metrics (§6.5.1/§6.5.2) —
 * DescribeReplicationTasks's ReplicationTaskStats has no CDC lag/pending
 * fields at all; those only exist as CloudWatch metrics under the
 * `AWS/DMS` namespace, dimensioned by ReplicationInstanceIdentifier +
 * ReplicationTaskIdentifier (whose value is the task's resource ID, not its
 * name — see getDmsTaskIdentifiers). Both Q7 (aq7ReadinessEval) and F1
 * (af1FinalCdcWait) read the same two metrics — the difference between
 * them is what the caller does with the numbers (advisory report vs.
 * blocking gate), not how they're fetched.
 */
export interface IDmsCdcMetrics {
  /** CDCLatencyTarget (seconds) — null when CloudWatch has no recent data
   * point yet (e.g. task just started, or fully caught up with no new
   * events to time). */
  cdcLagSeconds: number | null;
  /** CDCChangesMemorySource + CDCChangesDiskSource (row count) — null
   * under the same no-data-point condition as cdcLagSeconds. */
  pendingChangesCount: number | null;
}

export async function getDmsCdcMetrics(
  replicationInstanceIdentifier: string,
  replicationTaskIdentifier: string,
  credentials: AwsCredentialIdentityProvider,
  region: string,
): Promise<IDmsCdcMetrics> {
  const client = new CloudWatchClient(awsClientConfig(region, credentials));

  const dimensions = [
    { Name: 'ReplicationInstanceIdentifier', Value: replicationInstanceIdentifier },
    { Name: 'ReplicationTaskIdentifier', Value: replicationTaskIdentifier },
  ];
  const endTime = new Date();
  const startTime = new Date(endTime.getTime() - 10 * 60 * 1000);

  const result = await client.send(
    new GetMetricDataCommand({
      StartTime: startTime,
      EndTime: endTime,
      MetricDataQueries: [
        {
          Id: 'cdcLatencyTarget',
          MetricStat: {
            Metric: {
              Namespace: 'AWS/DMS',
              MetricName: 'CDCLatencyTarget',
              Dimensions: dimensions,
            },
            Period: 60,
            Stat: 'Average',
          },
        },
        {
          Id: 'cdcChangesMemorySource',
          MetricStat: {
            Metric: {
              Namespace: 'AWS/DMS',
              MetricName: 'CDCChangesMemorySource',
              Dimensions: dimensions,
            },
            Period: 60,
            Stat: 'Average',
          },
        },
        {
          Id: 'cdcChangesDiskSource',
          MetricStat: {
            Metric: {
              Namespace: 'AWS/DMS',
              MetricName: 'CDCChangesDiskSource',
              Dimensions: dimensions,
            },
            Period: 60,
            Stat: 'Average',
          },
        },
      ],
    }),
  );

  const latest = (id: string): number | null => {
    const series = result.MetricDataResults?.find((r) => r.Id === id);
    return series?.Values?.[0] ?? null;
  };

  const cdcLagSeconds = latest('cdcLatencyTarget');
  const memorySource = latest('cdcChangesMemorySource');
  const diskSource = latest('cdcChangesDiskSource');
  const pendingChangesCount =
    memorySource === null && diskSource === null
      ? null
      : (memorySource ?? 0) + (diskSource ?? 0);

  return { cdcLagSeconds, pendingChangesCount };
}

export interface IDmsCdcLagWindow {
  /** Highest per-minute CDCLatencyTarget maximum in the window (seconds) —
   * null when the window holds no data point. */
  maxLagSeconds: number | null;
  /** Whether data points reach back to the start of the window. False when
   * the task started (or resumed) partway through it, so the window cannot
   * yet show the lag held for its full length. */
  coversWindow: boolean;
}

/** A data point within this much of the window start counts as covering
 * it: CloudWatch aligns 60-second periods to the minute, so the oldest
 * period of a fully-populated window can start up to one period late. */
const WINDOW_COVERAGE_TOLERANCE_MS = 2 * 60 * 1000;

/**
 * Reads CDCLatencyTarget over the last `windowMinutes` for Q7's "lag ≤ max,
 * sustained for the window" check (§6.5.1). Each 60-second period reports
 * its Maximum rather than its Average, so a spike inside a minute is not
 * averaged away.
 */
export async function getDmsCdcLagWindow(
  replicationInstanceIdentifier: string,
  replicationTaskIdentifier: string,
  credentials: AwsCredentialIdentityProvider,
  region: string,
  windowMinutes: number,
): Promise<IDmsCdcLagWindow> {
  const client = new CloudWatchClient(awsClientConfig(region, credentials));

  const endTime = new Date();
  const startTime = new Date(endTime.getTime() - windowMinutes * 60 * 1000);

  const result = await client.send(
    new GetMetricDataCommand({
      StartTime: startTime,
      EndTime: endTime,
      MetricDataQueries: [
        {
          Id: 'cdcLatencyTargetMax',
          MetricStat: {
            Metric: {
              Namespace: 'AWS/DMS',
              MetricName: 'CDCLatencyTarget',
              Dimensions: [
                {
                  Name: 'ReplicationInstanceIdentifier',
                  Value: replicationInstanceIdentifier,
                },
                {
                  Name: 'ReplicationTaskIdentifier',
                  Value: replicationTaskIdentifier,
                },
              ],
            },
            Period: 60,
            Stat: 'Maximum',
          },
        },
      ],
    }),
  );

  const series = result.MetricDataResults?.find(
    (r) => r.Id === 'cdcLatencyTargetMax',
  );
  const values = series?.Values ?? [];
  if (values.length === 0) {
    return { maxLagSeconds: null, coversWindow: false };
  }

  const timestamps = (series?.Timestamps ?? []).map((ts) =>
    new Date(ts).getTime(),
  );
  const oldest = timestamps.length > 0 ? Math.min(...timestamps) : Infinity;
  return {
    maxLagSeconds: Math.max(...values),
    coversWindow: oldest - startTime.getTime() <= WINDOW_COVERAGE_TOLERANCE_MS,
  };
}
