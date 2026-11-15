/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IConfigureExecutionSettingsRow as SettingsRow } from '@mat/engine-database-api';
import type { IHybridLockReason } from './execution-settings-rules';

/** Why a locked Oracle row's Hybrid data migration is forced to No: the same
 * causes the engine's lock checks. */
export function hybridLockReasons(
  row: Pick<SettingsRow, 'tablesWithoutPk' | 'dmsUnsupportedTypeTableCount'>,
): IHybridLockReason[] {
  const reasons: IHybridLockReason[] = [];
  if ((row.tablesWithoutPk ?? 0) > 0) {
    reasons.push({ key: 'tablesWithoutPk', count: row.tablesWithoutPk });
  }
  if (row.dmsUnsupportedTypeTableCount == null) {
    reasons.push({ key: 'dmsUnsupportedTypesNotCollected' });
  } else if (row.dmsUnsupportedTypeTableCount > 0) {
    reasons.push({
      key: 'dmsUnsupportedTypes',
      count: row.dmsUnsupportedTypeTableCount,
    });
  }
  return reasons;
}
