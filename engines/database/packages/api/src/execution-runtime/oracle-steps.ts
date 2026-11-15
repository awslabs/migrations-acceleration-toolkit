/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/** The Oracle execution workflow's task ids. */
export const ORACLE_STEPS = {
  sourceDdl: 'ub1-source-ddl',
  dbaQuiesce: 'ua1-dba-quiesce',
  dataPumpExport: 'a1-data-pump-export',
  uploadDmp: 'u2-upload-dmp',
  importToRds: 'a2-import-to-rds',
  pauseTargetTriggers: 'ub2-pause-target-triggers',
  startDmsCdc: 'ab3-start-dms-cdc',
  readinessEval: 'aq7-readiness-eval',
  cutoverApproval: 'uq7-cutover-approval',
  quiesceSource: 'uq7q-quiesce-source',
  finalCdcWait: 'af1-final-cdc-wait',
  reportSourceValidation: 'uf2a-report-source-validation',
  dataValidation: 'af3-data-validation',
  appTesting: 'ua3-app-testing',
  bringOnline: 'f2-bring-online',
  release: 'uf4-release',
} as const;
