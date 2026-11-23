/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { parseInventoryCsv } from './discovery.js';
import {
  CSV_FIELD_DEFS,
  REQUIRED_CSV_HEADERS,
  ORACLE_QUESTIONNAIRE_DEFAULTS,
} from '../schema/inventory.js';
import {
  SQLSERVER_REQUIRED_CSV_HEADERS,
  SQLSERVER_QUESTIONNAIRE_DEFAULTS,
} from '../schema/sqlserver-inventory.js';
import {
  buildRequiredOnlyCsv,
  sqlServerTypeOf,
} from './discovery.test-support.js';

describe('questionnaire defaults are applied at parse time when columns are absent', () => {
  it('fills Oracle questionnaire defaults for a CSV with no questionnaire columns', () => {
    const csv = buildRequiredOnlyCsv(
      REQUIRED_CSV_HEADERS,
      (h) => CSV_FIELD_DEFS[h].type,
    );

    const { records, errors } = parseInventoryCsv(csv);

    expect(errors).toEqual([]);
    expect(records).toHaveLength(1);
    const record = records[0] as Record<string, unknown>;

    // Every Oracle questionnaire default must be present on the parsed record.
    for (const [key, expected] of Object.entries(
      ORACLE_QUESTIONNAIRE_DEFAULTS,
    )) {
      expect(record[key], `default for ${key}`).toBe(expected);
    }
    // Sanity: the booleans are real `false`, not `undefined` — so the Edit form
    // renders the "No" radio rather than a blank group.
    expect(record.isIsvCotsApplication).toBe(false);
    expect(record.readReplicaCount).toBe(0);
  });

  it('fills SQL Server questionnaire defaults, including the true-divergence and legacy fallback chain', () => {
    // "Read Only Replica" is a required SQL Server column; set it to Yes so the
    // fallback chain (isReadReplicaRequired ← readOnlyReplica) is exercised.
    const csv = buildRequiredOnlyCsv(
      SQLSERVER_REQUIRED_CSV_HEADERS,
      sqlServerTypeOf,
      { 'SQL Server Current Edition': 'Enterprise', 'Read Only Replica': 'Y' },
    );

    const { records, errors } = parseInventoryCsv(csv);

    expect(errors).toEqual([]);
    expect(records).toHaveLength(1);
    const record = records[0] as Record<string, unknown>;

    // Divergence from Oracle: this one defaults to true.
    expect(record.isCompatibleWithMinimumVersion).toBe(true);
    // Flat defaults.
    expect(record.isCOTSApplication).toBe(false);
    expect(record.readReplicaCount).toBe(0);
    expect(record.requireMultiAZ).toBe(false);
    // Legacy fallback: readOnlyReplica=Yes flows into isReadReplicaRequired
    // rather than the flat `false` default.
    expect(record.readOnlyReplica).toBe(true);
    expect(record.isReadReplicaRequired).toBe(true);
    // targetAWSRegion is defaulted separately at parse time.
    expect(record.targetAWSRegion).toBe('us-east-1');
  });

  it('does not overwrite questionnaire values the user did supply', () => {
    const headers = [...REQUIRED_CSV_HEADERS, 'isIsvCotsApplication'];
    const csv = buildRequiredOnlyCsv(headers, (h) => CSV_FIELD_DEFS[h].type, {
      isIsvCotsApplication: 'Y',
    });

    const { records, errors } = parseInventoryCsv(csv);

    expect(errors).toEqual([]);
    expect(records[0].isIsvCotsApplication).toBe(true);
  });
});

describe('"RAC required" when the inventory file predates the column', () => {
  // "RAC required" asks whether the TARGET needs RAC, which an inventory
  // collected before the question existed cannot answer. Assuming the target
  // keeps what the source runs leaves such a file assessing as it did when the
  // source's own RAC usage was the only input.
  const RAC = 'Real Application Clusters (RAC)';

  it('assumes Yes for a RAC source when the column is absent', () => {
    const csv = buildRequiredOnlyCsv(
      REQUIRED_CSV_HEADERS,
      (h) => CSV_FIELD_DEFS[h].type,
      { featureUsage: `"Oracle Multitenant,${RAC}"` },
    );

    const { records, errors } = parseInventoryCsv(csv);

    expect(errors).toEqual([]);
    expect(records[0].racRequired).toBe(true);
  });

  it('assumes No for a single-instance source when the column is absent', () => {
    const csv = buildRequiredOnlyCsv(
      REQUIRED_CSV_HEADERS,
      (h) => CSV_FIELD_DEFS[h].type,
      { featureUsage: 'Oracle Multitenant' },
    );

    const { records, errors } = parseInventoryCsv(csv);

    expect(errors).toEqual([]);
    expect(records[0].racRequired).toBe(false);
  });

  it('takes a supplied No over the source RAC usage', () => {
    // The whole point of the question: a RAC source being consolidated onto a
    // single target instance. A blank cell in a column that IS present is that
    // same deliberate No, like every other questionnaire boolean.
    const headers = [...REQUIRED_CSV_HEADERS, 'racRequired'];
    const csv = buildRequiredOnlyCsv(headers, (h) => CSV_FIELD_DEFS[h].type, {
      featureUsage: `"Oracle Multitenant,${RAC}"`,
      racRequired: '',
    });

    const { records, errors } = parseInventoryCsv(csv);

    expect(errors).toEqual([]);
    expect(records[0].racRequired).toBe(false);
  });

  it('ignores a retired isRacCluster column instead of keeping it as an annotation', () => {
    const headers = [...REQUIRED_CSV_HEADERS, 'isRacCluster'];
    const csv = buildRequiredOnlyCsv(headers, (h) =>
      h === 'isRacCluster' ? 'boolean' : CSV_FIELD_DEFS[h].type,
    );

    const { records, errors } = parseInventoryCsv(csv);

    expect(errors).toEqual([]);
    expect(records[0]).not.toHaveProperty('isRacCluster');
  });
});

describe('optional numeric columns left blank', () => {
  // A blank tablesWithoutKeyCount means "not collected". Coercing it to 0 would
  // tell Configure execution settings that every table has a key.
  it('leaves them unset instead of 0, without a warning', () => {
    const headers = [...REQUIRED_CSV_HEADERS, 'tablesWithoutKeyCount'];
    const csv = buildRequiredOnlyCsv(headers, (h) => CSV_FIELD_DEFS[h].type, {
      tablesWithoutKeyCount: '',
    });

    const { records, errors } = parseInventoryCsv(csv);

    expect(errors).toEqual([]);
    expect(
      (records[0] as Record<string, unknown>).tablesWithoutKeyCount,
    ).toBeUndefined();
  });

  it('keeps a collected 0', () => {
    const headers = [...REQUIRED_CSV_HEADERS, 'tablesWithoutKeyCount'];
    const csv = buildRequiredOnlyCsv(headers, (h) => CSV_FIELD_DEFS[h].type, {
      tablesWithoutKeyCount: '0',
    });

    const { records } = parseInventoryCsv(csv);

    expect((records[0] as Record<string, unknown>).tablesWithoutKeyCount).toBe(
      0,
    );
  });
});

describe('the Database Identifier is checked at upload', () => {
  /** A CSV of the required columns with one row per identifier, plus a
   * `sourceEngine` column when `engines` is given. */
  function csvWithIds(ids: string[], engines?: string[]): string {
    const [header, row] = buildRequiredOnlyCsv(
      REQUIRED_CSV_HEADERS,
      (h) => CSV_FIELD_DEFS[h].type,
    )
      .trim()
      .split('\n');
    const at = header.split(',').indexOf('dbIdentifier');
    const rows = ids.map((id, n) => {
      const cells = row.split(',');
      cells[at] = id;
      if (engines) cells.push(engines[n]);
      return cells.join(',');
    });
    return (
      [engines ? `${header},sourceEngine` : header, ...rows].join('\n') + '\n'
    );
  }

  it('imports a CDB/PDB pair with its slash turned into an underscore, and says so', () => {
    const { records, errors, renamed } = parseInventoryCsv(
      csvWithIds(['ORCLCDB/PDB1', 'SALESDB']),
    );

    expect(errors).toEqual([]);
    expect(records.map((r) => r.dbIdentifier)).toEqual([
      'ORCLCDB_PDB1',
      'SALESDB',
    ]);
    expect(renamed).toEqual(["Row 2: 'ORCLCDB/PDB1' → 'ORCLCDB_PDB1'"]);
  });

  it('drops a row whose dbIdentifier a file name cannot hold, with why', () => {
    const { records, errors } = parseInventoryCsv(
      csvWithIds(['ORCL PDB1', 'SALESDB']),
    );

    expect(records.map((r) => r.dbIdentifier)).toEqual(['SALESDB']);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^Row 2: Database Identifier 'ORCL PDB1'/);
  });

  it('drops a later row with the same identifier, including one that only matches once its slash is replaced', () => {
    const { records, errors } = parseInventoryCsv(
      csvWithIds(['ORCLCDB_PDB1', 'ORCLCDB/PDB1', 'ORCLCDB_PDB1']),
    );

    expect(records.map((r) => r.dbIdentifier)).toEqual(['ORCLCDB_PDB1']);
    expect(errors).toEqual([
      expect.stringMatching(/^Row 3: .*already used by row 2/),
      expect.stringMatching(/^Row 4: .*already used by row 2/),
    ]);
  });

  it('keeps the identifier of a sqlserver row as written, as the record edits do', () => {
    const { records, errors, renamed } = parseInventoryCsv(
      csvWithIds(
        ['SQLHOST\\INST1', 'SQLHOST/INST2', 'ORCLCDB/PDB1'],
        ['sqlserver', 'sqlserver', 'oracle'],
      ),
    );

    expect(errors).toEqual([]);
    expect(records.map((r) => r.dbIdentifier)).toEqual([
      'SQLHOST\\INST1',
      'SQLHOST/INST2',
      'ORCLCDB_PDB1',
    ]);
    expect(renamed).toEqual(["Row 4: 'ORCLCDB/PDB1' → 'ORCLCDB_PDB1'"]);
  });

  it('still refuses a duplicate sqlserver identifier, as the record edits do', () => {
    const { records, errors } = parseInventoryCsv(
      csvWithIds(
        ['SQLHOST/INST1', 'SQLHOST/INST1'],
        ['sqlserver', 'sqlserver'],
      ),
    );

    expect(records).toHaveLength(1);
    expect(errors).toEqual([
      expect.stringMatching(/^Row 3: .*already used by row 2/),
    ]);
  });

  it('does not let a row that fails the schema hold its identifier against a later valid row', () => {
    const { records, errors, renamed } = parseInventoryCsv(
      csvWithIds(['ORCLCDB/PDB1', 'ORCLCDB_PDB1'], ['mysql', 'oracle']),
    );

    expect(records.map((r) => r.dbIdentifier)).toEqual(['ORCLCDB_PDB1']);
    expect(errors).toEqual([
      expect.stringMatching(
        /^Row 2: Schema validation failed for "ORCLCDB\/PDB1"/,
      ),
    ]);
    expect(renamed).toEqual([]);
  });

  it('drops a later row whose identifier gives the same AWS resource name, saying which row it clashes with', () => {
    const { records, errors } = parseInventoryCsv(
      csvWithIds(['ORCLCDB_PDB1', 'ORCLCDB-PDB1', 'SALESDB']),
    );

    expect(records.map((r) => r.dbIdentifier)).toEqual([
      'ORCLCDB_PDB1',
      'SALESDB',
    ]);
    expect(errors).toEqual([
      expect.stringMatching(
        /^Row 3: Database Identifier 'ORCLCDB-PDB1' gives the same AWS resource name 'orclcdb-pdb1' as 'ORCLCDB_PDB1'.*is row 2/,
      ),
    ]);
  });
});
