/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { WaveStatus } from '../../schema/migrations.js';
import type { ResourceStatus } from '../../schema/resource-registry.js';

// The two enums share names except wave `executing` → resource `in_progress`.
export function waveStatusToResourceStatus(status: WaveStatus): ResourceStatus {
  return status === 'executing' ? 'in_progress' : status;
}
