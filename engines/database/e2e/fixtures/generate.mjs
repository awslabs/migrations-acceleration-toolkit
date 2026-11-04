/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 *
 * Generates the multi-row e2e inventory fixtures from the sample inventory files
 * in fixtures/base. Each output row is a distinct database/server tuned to
 * exercise a different assessment branch, while the CSV header stays identical
 * to the real inventory schema (so the upload parser accepts it unchanged).
 *
 *   Oracle base:     fixtures/base/oracle-inventory-sample.csv
 *   SQL Server base: fixtures/base/sqlserver-inventory-sample.csv
 *
 * Run:  node fixtures/generate.mjs        (from engines/database/e2e)
 * Outputs: fixtures/oracle-scenarios.csv, fixtures/sqlserver-scenarios.csv
 *
 * Keeping this as a generator (rather than hand-typed CSVs) keeps the ~60-column
 * rows correct and makes the row→scenario intent reviewable in one place. The
 * generated CSVs are committed and are what the specs actually upload.
 */

import { dirname, resolve } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';

import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const baseDir = resolve(here, 'base');

// Region pinning is per-engine because Oracle EE orderability is
// region/account-specific: this account has NO orderable oracle-ee options in
// us-east-1 (DescribeOrderableDBInstanceOptions rejects it) but DOES in
// us-west-2, so Oracle sizing only succeeds there. SQL Server works in
// us-east-1, where its golden pricing values are pinned.
const ORACLE_REGION = 'us-west-2';
const SQLSERVER_REGION = 'us-east-1';

// ── Minimal CSV parse/format (values here contain no embedded newlines) ───────
function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function formatCsvField(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function readCsv(path) {
  const lines = readFileSync(path, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  const headers = splitCsvLine(lines[0]);
  const rows = lines.slice(1).map((l) => {
    const vals = splitCsvLine(l);
    const rec = {};
    headers.forEach((h, i) => (rec[h] = vals[i] ?? ''));
    return rec;
  });
  return { headers, rows };
}

/** Clone a base row, apply overrides, and set the identity/region columns. */
function scenarioRow(base, overrides) {
  return { ...base, ...overrides };
}

function writeCsv(path, headers, rows) {
  const body = [headers.join(',')]
    .concat(rows.map((r) => headers.map((h) => formatCsvField(r[h])).join(',')))
    .join('\n');
  writeFileSync(path, body + '\n');
  console.log(`wrote ${path} (${rows.length} rows)`);
}

// ── Oracle fixtures ───────────────────────────────────────────────────────────
function buildOracle() {
  const { headers, rows } = readCsv(
    resolve(baseDir, 'oracle-inventory-sample.csv'),
  );
  // Base template: the non-RAC Enterprise row (clean, assessable to RDS).
  const clean =
    rows.find(
      (r) => !(r.featureUsage ?? '').includes('Real Application Clusters'),
    ) ?? rows[0];
  const base = { ...clean };
  // Pin region for all rows so golden values resolve against us-east-1.
  const withRegion = (o) => ({ ...o, targetAWSRegion: ORACLE_REGION });

  const out = [
    // 1) Happy path: EE, within RDS, Single-AZ, small gp3 tier, BYOL.
    scenarioRow(
      base,
      withRegion({
        dbIdentifier: 'HAPPY/PDB1',
        dbEngineVersion: '19',
        dbEngineEdition: 'Enterprise Edition',
        racRequired: 'N',
        featureUsage: 'Oracle Multitenant, Parallel SQL Query Execution',
        eeFeatureUsage: 'None',
        storageAllocatedGb: '150',
        storageUsedGb: '90',
        requireMultiAZ: 'N',
        preferLicenseIncluded: 'N',
        isReadReplicaRequired: 'N',
        Environment: 'prod',
      }),
    ),
    // 2) Multi-AZ: same shape but requireMultiAZ=Y (compute x2, Multi-AZ storage).
    scenarioRow(
      base,
      withRegion({
        dbIdentifier: 'MULTIAZ/PDB1',
        dbEngineVersion: '19',
        dbEngineEdition: 'Enterprise Edition',
        racRequired: 'N',
        featureUsage: 'Oracle Multitenant',
        eeFeatureUsage: 'None',
        storageAllocatedGb: '150',
        requireMultiAZ: 'Y',
        preferLicenseIncluded: 'N',
        Environment: 'prod',
      }),
    ),
    // 3) Specialist: the target has to run RAC (racRequired=Y), which RDS does
    //    not offer, so target-selection fails the row and routes it to Review
    //    Assessment Issues. The source runs RAC too and uses an
    //    RDS-unsupported feature, so clearing racRequired alone is not enough
    //    to make the row assessable — the spec's fix clears both.
    scenarioRow(
      base,
      withRegion({
        dbIdentifier: 'RACEXA/PDB1',
        dbEngineVersion: '19',
        dbEngineEdition: 'Enterprise Edition',
        racRequired: 'Y',
        nodeCount: '2',
        featureUsage:
          'Real Application Clusters (RAC), Database Vault, Oracle Multitenant',
        requireMultiAZ: 'N',
        Environment: 'prod',
      }),
    ),
    // 3b) A SECOND specialist failure, so the review-assessment-issues spec has
    //     one failing row to fix and one to switch to "not included" — the two
    //     halves of the re-assess behaviour. Same racRequired + RDS-unsupported
    //     shape as (3) because that branch fails in target-selection, before any
    //     AWS sizing call, and so is environment-independent.
    scenarioRow(
      base,
      withRegion({
        dbIdentifier: 'DROPME/PDB1',
        dbEngineVersion: '19',
        dbEngineEdition: 'Enterprise Edition',
        racRequired: 'Y',
        nodeCount: '2',
        featureUsage:
          'Real Application Clusters (RAC), Database Vault, Oracle Multitenant',
        requireMultiAZ: 'N',
        Environment: 'prod',
      }),
    ),
    // 4) Large storage: >=200 GiB so Oracle uses the 12000/500 gp3 baseline tier.
    scenarioRow(
      base,
      withRegion({
        dbIdentifier: 'BIGVOL/PDB1',
        dbEngineVersion: '19',
        dbEngineEdition: 'Enterprise Edition',
        racRequired: 'N',
        featureUsage: 'Oracle Multitenant',
        eeFeatureUsage: 'None',
        storageAllocatedGb: '4000',
        storageUsedGb: '3200',
        requireMultiAZ: 'N',
        preferLicenseIncluded: 'N',
        Environment: 'prod',
      }),
    ),
    // 5) io2 storage: high provisioned IOPS AND throughput beyond gp3 economics
    //    → io2. Oracle's selectStorageType needs BOTH iops and throughput in the
    //    io2 band (64k<=iops<256k and 4000<=throughput<16000), else it throws
    //    SIZING_STORAGE_TYPE_NOT_FOUND.
    scenarioRow(
      base,
      withRegion({
        dbIdentifier: 'HIGHIO/PDB1',
        dbEngineVersion: '19',
        dbEngineEdition: 'Enterprise Edition',
        racRequired: 'N',
        featureUsage: 'Oracle Multitenant',
        eeFeatureUsage: 'None',
        storageAllocatedGb: '500',
        dbIopsAvgP99: '90000',
        dbIopsMaxP50: '90000',
        dbThroughputAvgP99: '5000',
        dbThroughputMaxP50: '5000',
        requireMultiAZ: 'N',
        Environment: 'prod',
      }),
    ),
    // 6) EE → SE downgrade: license-included, small instance, no EE-only feature.
    scenarioRow(
      base,
      withRegion({
        dbIdentifier: 'DOWNGR/PDB1',
        dbEngineVersion: '19',
        dbEngineEdition: 'Enterprise Edition',
        racRequired: 'N',
        featureUsage: 'Oracle Multitenant',
        eeFeatureUsage: 'None',
        clusterVcpuCount: '4',
        clusterTotalMemoryGb: '32',
        storageAllocatedGb: '120',
        requireMultiAZ: 'N',
        preferLicenseIncluded: 'Y',
        isReadReplicaRequired: 'N',
        Environment: 'prod',
      }),
    ),
    // 7) Read replica: isReadReplicaRequired=Y → read-replica cost folds in.
    scenarioRow(
      base,
      withRegion({
        dbIdentifier: 'REPLICA/PDB1',
        dbEngineVersion: '19',
        dbEngineEdition: 'Enterprise Edition',
        racRequired: 'N',
        featureUsage: 'Oracle Multitenant',
        eeFeatureUsage: 'None',
        storageAllocatedGb: '150',
        requireMultiAZ: 'N',
        isReadReplicaRequired: 'Y',
        Environment: 'prod',
      }),
    ),
    // 8) Version upgrade: source < 19 (18c) but compatible → upgrade to 19.
    scenarioRow(
      base,
      withRegion({
        dbIdentifier: 'UPGRADE/PDB1',
        dbEngineVersion: '18c',
        dbEngineEdition: 'Enterprise Edition',
        racRequired: 'N',
        featureUsage: 'Oracle Multitenant',
        eeFeatureUsage: 'None',
        storageAllocatedGb: '150',
        requireMultiAZ: 'N',
        isCompatibleWithMinimumVersion: 'Y',
        isCOTSApplicationCompatibleWithMinimumSupportedVersion: 'Y',
        Environment: 'prod',
      }),
    ),
  ];

  writeCsv(resolve(here, 'oracle-scenarios.csv'), headers, out);
}

// ── SQL Server fixtures ───────────────────────────────────────────────────────
function buildSqlServer() {
  const { headers, rows } = readCsv(
    resolve(baseDir, 'sqlserver-inventory-sample.csv'),
  );
  const base = { ...rows[0] };

  // A collector export may lack the questionnaire columns — append the
  // recognised optional headers the assessment reads so scenarios can drive them.
  const extraHeaders = [
    'targetAWSRegion',
    'Environment',
    'requireMultiAZ',
    'softwareAssuranceAvailable',
    'osLevelAccessRequired',
    'systemAccessRequired',
    'minimalCutoverDowntimeRequired',
    'allTableHavePK',
    'isReadReplicaRequired',
  ];
  const outHeaders = [
    ...headers,
    ...extraHeaders.filter((h) => !headers.includes(h)),
  ];

  const withDefaults = (o) => ({
    targetAWSRegion: SQLSERVER_REGION,
    requireMultiAZ: 'N',
    softwareAssuranceAvailable: 'N',
    osLevelAccessRequired: 'N',
    systemAccessRequired: 'N',
    minimalCutoverDowntimeRequired: 'N',
    allTableHavePK: 'Y',
    isReadReplicaRequired: 'N',
    ...o,
  });

  const out = [
    // 1) Happy path: Standard 2019 (v15), RDS compatible → RDS, single-tier gp3.
    scenarioRow(
      base,
      withDefaults({
        'Server Name': 'SQL-HAPPY-01',
        'SQL Server Current Edition': 'Standard Edition',
        'SQL Server current Version': '15.0.4430.1',
        'RDS Compatible': 'Y',
        'Enterprise Level Feature Used': '',
        'Logical CPU Count': '8',
        'MaxMemorySettings GB': '32',
        'Total Storage(GB)': '1500',
        Environment: 'prod',
      }),
    ),
    // 2) BYOM: SQL-HAPPY-01 with Software Assurance available, which is the one
    //    input that decides License Included vs Bring Your Own Media. Kept
    //    byte-identical to the happy row otherwise so `byom.spec.ts` can use
    //    the pair as a controlled comparison — the licence model is the only
    //    thing that may differ between them.
    scenarioRow(
      base,
      withDefaults({
        'Server Name': 'SQL-BYOM-01',
        'SQL Server Current Edition': 'Standard Edition',
        'SQL Server current Version': '15.0.4430.1',
        'RDS Compatible': 'Y',
        'Enterprise Level Feature Used': '',
        'Logical CPU Count': '8',
        'MaxMemorySettings GB': '32',
        'Total Storage(GB)': '1500',
        Environment: 'prod',
        softwareAssuranceAvailable: 'Y',
      }),
    ),
    // 3) Non-prod → Developer edition.
    scenarioRow(
      base,
      withDefaults({
        'Server Name': 'SQL-DEV-01',
        'SQL Server Current Edition': 'Standard Edition',
        'SQL Server current Version': '15.0.4430.1',
        'RDS Compatible': 'Y',
        'Enterprise Level Feature Used': '',
        'Logical CPU Count': '8',
        'MaxMemorySettings GB': '32',
        'Total Storage(GB)': '500',
        Environment: 'non-prod',
      }),
    ),
    // 4) Multi-AZ: compute x2 + Multi-AZ storage; unbundled SQL license once.
    scenarioRow(
      base,
      withDefaults({
        'Server Name': 'SQL-MULTIAZ-01',
        'SQL Server Current Edition': 'Standard Edition',
        'SQL Server current Version': '15.0.4430.1',
        'RDS Compatible': 'Y',
        'Enterprise Level Feature Used': '',
        'Logical CPU Count': '8',
        'MaxMemorySettings GB': '32',
        'Total Storage(GB)': '1000',
        requireMultiAZ: 'Y',
        Environment: 'prod',
      }),
    ),
    // 5) Small instance: exercises SQL Server 4-vCPU license floor.
    scenarioRow(
      base,
      withDefaults({
        'Server Name': 'SQL-SMALL-01',
        'SQL Server Current Edition': 'Standard Edition',
        'SQL Server current Version': '15.0.4430.1',
        'RDS Compatible': 'Y',
        'Enterprise Level Feature Used': '',
        'Logical CPU Count': '2',
        'MaxMemorySettings GB': '16',
        'Total Storage(GB)': '400',
        Environment: 'prod',
      }),
    ),
    // 6) Enterprise features + upgrade planned → stays Enterprise Edition.
    scenarioRow(
      base,
      withDefaults({
        'Server Name': 'SQL-ENT-01',
        'SQL Server Current Edition': 'Enterprise Edition',
        'SQL Server current Version': '15.0.4430.1',
        'RDS Compatible': 'Y',
        'Enterprise Level Feature Used': 'Online Indexes,Resource Governor',
        'Always ON AG enabled': 'Y',
        'Logical CPU Count': '16',
        'MaxMemorySettings GB': '64',
        'Total Storage(GB)': '2000',
        isUpgradeTo2019OrNewerPlanned: 'Y',
        Environment: 'prod',
      }),
    ),
    // 7) RDS Custom / BYOM: OS-level access + software assurance → platform
    //    `rds-custom` with license model `byom`.
    scenarioRow(
      base,
      withDefaults({
        'Server Name': 'SQL-CUSTOM-01',
        'SQL Server Current Edition': 'Enterprise Edition',
        'SQL Server current Version': '15.0.4430.1',
        'RDS Compatible': 'N',
        'RDS Custom Compatible': 'Y',
        'Enterprise Level Feature Used': '',
        'Logical CPU Count': '16',
        'MaxMemorySettings GB': '64',
        'Total Storage(GB)': '2000',
        osLevelAccessRequired: 'Y',
        softwareAssuranceAvailable: 'Y',
        Environment: 'prod',
      }),
    ),
  ];

  writeCsv(resolve(here, 'sqlserver-scenarios.csv'), outHeaders, out);
}

buildOracle();
buildSqlServer();
