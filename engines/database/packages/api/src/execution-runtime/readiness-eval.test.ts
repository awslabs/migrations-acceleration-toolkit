/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IMigrationExecutionSettings } from '../schema/execution-settings.js';

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';

let record: IInventoryRecord;
function useRecord(value: IInventoryRecord): void {
  record = value;
}

const { mockLoadExecutionSettings } = vi.hoisted(() => ({
  mockLoadExecutionSettings: vi.fn(),
}));
vi.mock('../procedures/inventory-io.js', () => ({
  loadExecutionSettings: mockLoadExecutionSettings,
}));

const { mockResolveDmsTaskContext, mockGetDmsTaskIdentifiers } = vi.hoisted(
  () => ({
    mockResolveDmsTaskContext: vi.fn(),
    mockGetDmsTaskIdentifiers: vi.fn(),
  }),
);
vi.mock('./dms-cdc.js', () => ({
  resolveDmsTaskContext: mockResolveDmsTaskContext,
  getDmsTaskIdentifiers: mockGetDmsTaskIdentifiers,
}));

const { mockGetDmsCdcMetrics, mockGetDmsCdcLagWindow } = vi.hoisted(() => ({
  mockGetDmsCdcMetrics: vi.fn(),
  mockGetDmsCdcLagWindow: vi.fn(),
}));
vi.mock('./dms-cloudwatch-metrics.js', () => ({
  getDmsCdcMetrics: mockGetDmsCdcMetrics,
  getDmsCdcLagWindow: mockGetDmsCdcLagWindow,
}));

vi.mock('@aws-sdk/client-database-migration-service', () => ({
  DatabaseMigrationServiceClient: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

import { runReadinessEval } from './readiness-eval.js';

function makeRecord(
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return {
    dbIdentifier: 'orcl-db1',
    targetAWSRegion: 'us-east-1',
    recMigrationStrategy: 'oracle-data-pump-and-aws-dms',
    ...overrides,
  } as unknown as IInventoryRecord;
}

function makeSettings(
  overrides: Partial<IMigrationExecutionSettings> = {},
): IMigrationExecutionSettings {
  return {
    migrationId: MIGRATION_ID,
    executionMode: 'hybrid',
    workerPlacement: 'option-a',
    cdcReadiness: { lagSecondsMax: 5, lagSustainedMinutes: 10 },
    targetAwsAccountId: '123456789012',
    ...overrides,
  } as IMigrationExecutionSettings;
}

beforeEach(() => {
  vi.clearAllMocks();
  useRecord(makeRecord());
  mockLoadExecutionSettings.mockResolvedValue(makeSettings());
  mockResolveDmsTaskContext.mockResolvedValue({
    region: 'us-east-1',
    credentials: 'credentials',
    taskArn: 'arn:aws:dms:us-east-1:123456789012:task:ABC123',
  });
  mockGetDmsTaskIdentifiers.mockResolvedValue({
    replicationTaskIdentifier: 'my-task',
    replicationInstanceIdentifier: 'my-instance',
  });
  mockGetDmsCdcMetrics.mockResolvedValue({
    cdcLagSeconds: 2,
    pendingChangesCount: 0,
  });
  mockGetDmsCdcLagWindow.mockResolvedValue({
    maxLagSeconds: 4,
    coversWindow: true,
  });
});

describe('runReadinessEval', () => {
  it('Path B: reports lag/pending from CloudWatch and marks lag stable within threshold', async () => {
    const output = await runReadinessEval(MIGRATION_ID, record);

    expect(output.cdcLagSeconds).toBe(2);
    expect(output.pendingChangesCount).toBe(0);
    // Window max 4 <= the max CDC lag (5) for the whole 10 minutes.
    expect(output.lagStable).toBe(true);
    expect(output.cdcLagMaxInWindowSeconds).toBe(4);
    expect(output.lagWindowMinutes).toBe(10);
    expect(output.dmsTaskStatus).toBe('running');
    expect(mockGetDmsCdcLagWindow).toHaveBeenCalledWith(
      'my-instance',
      'my-task',
      'credentials',
      'us-east-1',
      10,
    );
  });

  it('Path B: marks lag unstable when it went above the threshold within the window, even if it is low now', async () => {
    // Latest value 2s, but a 90s spike earlier in the window.
    mockGetDmsCdcLagWindow.mockResolvedValue({
      maxLagSeconds: 90,
      coversWindow: true,
    });

    const output = await runReadinessEval(MIGRATION_ID, record);

    expect(output.cdcLagSeconds).toBe(2);
    expect(output.lagStable).toBe(false);
    expect(output.cdcLagMaxInWindowSeconds).toBe(90);
  });

  it('Path B: marks lag unstable when CDC has not run for the whole window yet', async () => {
    mockGetDmsCdcLagWindow.mockResolvedValue({
      maxLagSeconds: 1,
      coversWindow: false,
    });

    const output = await runReadinessEval(MIGRATION_ID, record);

    expect(output.lagStable).toBe(false);
  });

  it("Path B: uses each database's own thresholds", async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        cdcReadiness: { lagSecondsMax: 120, lagSustainedMinutes: 30 },
      }),
    );
    mockGetDmsCdcLagWindow.mockResolvedValue({
      maxLagSeconds: 90,
      coversWindow: true,
    });

    const output = await runReadinessEval(MIGRATION_ID, record);

    expect(mockLoadExecutionSettings).toHaveBeenCalledWith(
      MIGRATION_ID,
      'orcl-db1',
    );
    expect(output.lagStable).toBe(true);
    expect(output.lagWindowMinutes).toBe(30);
  });

  it('Path B: a window of 0 compares the latest value only', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        cdcReadiness: { lagSecondsMax: 5, lagSustainedMinutes: 0 },
      }),
    );
    mockGetDmsCdcMetrics.mockResolvedValue({
      cdcLagSeconds: 30,
      pendingChangesCount: 100,
    });

    const output = await runReadinessEval(MIGRATION_ID, record);

    expect(mockGetDmsCdcLagWindow).not.toHaveBeenCalled();
    expect(output.lagStable).toBe(false); // 30 > the max CDC lag (5)
    expect(output.lagWindowMinutes).toBeNull();
  });

  it('Path B: reports lagStable as null when CloudWatch has no data points in the window', async () => {
    mockGetDmsCdcLagWindow.mockResolvedValue({
      maxLagSeconds: null,
      coversWindow: false,
    });

    const output = await runReadinessEval(MIGRATION_ID, record);

    expect(output.lagStable).toBeNull();
  });
});
