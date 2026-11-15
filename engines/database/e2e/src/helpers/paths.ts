/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
/** engines/database/e2e */
export const e2eRoot = resolve(here, '../..');

export const fixtures = {
  oracleScenarios: resolve(e2eRoot, 'fixtures/oracle-scenarios.csv'),
  sqlServerScenarios: resolve(e2eRoot, 'fixtures/sqlserver-scenarios.csv'),
} as const;

/** Workflow names as they appear in the create-migration workflow dropdown. */
export const workflows = {
  oracle: 'Oracle DB Migration',
  sqlServer: 'SQL Server DB Migration',
} as const;
