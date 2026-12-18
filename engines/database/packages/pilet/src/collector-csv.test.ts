/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for the collector CSV helpers. `buildImportCsv` is the payload the
 * DB collector's final step uploads to the Discovery inventory, so it is
 * covered here without rendering the wizard.
 */
import { describe, it, expect } from 'vitest';
import {
  buildImportCsv,
  parseCsv,
  serializeCsv,
  type CollectionCsv,
} from './collector-csv';

const ORACLE_CSV: CollectionCsv = {
  headers: ['clusterName', 'dbIdentifier', 'dbEngineVersion'],
  rows: [
    { clusterName: 'host-a', dbIdentifier: 'XEPDB1', dbEngineVersion: '21.0' },
    { clusterName: 'host-b', dbIdentifier: 'ORCLPDB', dbEngineVersion: '19.0' },
  ],
};

describe('parseCsv', () => {
  it('strips surrounding quotes from headers and values', () => {
    const parsed = parseCsv('"a","b"\n"1","2"');
    expect(parsed.headers).toEqual(['a', 'b']);
    expect(parsed.rows).toEqual([{ a: '1', b: '2' }]);
  });

  it('returns no rows for a header-only CSV', () => {
    expect(parseCsv('"a","b"').rows).toEqual([]);
  });

  it('fills missing trailing values with empty strings', () => {
    expect(parseCsv('a,b,c\n1,2').rows).toEqual([{ a: '1', b: '2', c: '' }]);
  });

  it('keeps commas inside a quoted field instead of shifting later columns', () => {
    const parsed = parseCsv(
      'migrationSchemas,featureUsage,haSetup\n"CO, HR, SH","Partitioning, OLAP",none',
    );
    expect(parsed.rows).toEqual([
      {
        migrationSchemas: 'CO, HR, SH',
        featureUsage: 'Partitioning, OLAP',
        haSetup: 'none',
      },
    ]);
  });

  it('unescapes doubled quotes inside a quoted field', () => {
    expect(parseCsv('a,b\n"say ""hi""",2').rows).toEqual([
      { a: 'say "hi"', b: '2' },
    ]);
  });
});

describe('serializeCsv', () => {
  it('quotes every field and escapes embedded quotes', () => {
    const csv = serializeCsv(['a'], [{ a: 'say "hi"' }]);
    expect(csv).toBe('"a"\n"say ""hi"""');
  });

  it('emits an empty field for keys the row does not have', () => {
    expect(serializeCsv(['a', 'b'], [{ a: '1' }])).toBe('"a","b"\n"1",""');
  });
});

describe('buildImportCsv', () => {
  it('appends the targetAWSRegion header and writes the region to every row', () => {
    const csv = buildImportCsv({
      csv: ORACLE_CSV,
      targetRegion: 'ap-northeast-1',
    });

    const parsed = parseCsv(csv);
    expect(parsed.headers).toEqual([
      'clusterName',
      'dbIdentifier',
      'dbEngineVersion',
      'targetAWSRegion',
    ]);
    expect(parsed.rows.map((row) => row.targetAWSRegion)).toEqual([
      'ap-northeast-1',
      'ap-northeast-1',
    ]);
  });

  it('does not duplicate a targetAWSRegion header the collection already has', () => {
    const csv = buildImportCsv({
      csv: {
        headers: ['dbIdentifier', 'targetAWSRegion'],
        rows: [{ dbIdentifier: 'XEPDB1', targetAWSRegion: 'us-west-2' }],
      },
      targetRegion: 'eu-west-1',
    });

    const parsed = parseCsv(csv);
    expect(parsed.headers).toEqual(['dbIdentifier', 'targetAWSRegion']);
    expect(parsed.rows[0].targetAWSRegion).toBe('eu-west-1');
  });

  it('applies cluster-name edits keyed by dbIdentifier', () => {
    const csv = buildImportCsv({
      csv: ORACLE_CSV,
      targetRegion: 'us-east-1',
      clusterNameEdits: { ORCLPDB: 'renamed-cluster' },
    });

    const parsed = parseCsv(csv);
    expect(parsed.rows.map((row) => row.clusterName)).toEqual([
      'host-a',
      'renamed-cluster',
    ]);
  });

  it('keeps an explicitly cleared cluster name empty', () => {
    const csv = buildImportCsv({
      csv: ORACLE_CSV,
      targetRegion: 'us-east-1',
      clusterNameEdits: { XEPDB1: '' },
    });

    expect(parseCsv(csv).rows[0].clusterName).toBe('');
  });

  it('leaves rows untouched apart from the region when no edits are given', () => {
    const csv = buildImportCsv({
      csv: {
        headers: ['Server Name', 'DBCount'],
        rows: [{ 'Server Name': 'sql-01', DBCount: '12' }],
      },
      targetRegion: 'us-east-2',
    });

    expect(parseCsv(csv).rows[0]).toEqual({
      'Server Name': 'sql-01',
      DBCount: '12',
      targetAWSRegion: 'us-east-2',
    });
  });

  it('round-trips a quoted list column through parse and upload', () => {
    const collected = parseCsv(
      'dbIdentifier,migrationSchemas,haSetup\nORCLEE,"CO, HR, SH",none',
    );
    const csv = buildImportCsv({ csv: collected, targetRegion: 'us-east-1' });

    expect(parseCsv(csv).rows[0]).toEqual({
      dbIdentifier: 'ORCLEE',
      migrationSchemas: 'CO, HR, SH',
      haSetup: 'none',
      targetAWSRegion: 'us-east-1',
    });
  });

  it('does not upload the connection column of a combined collection', () => {
    const collected = parseCsv(
      'dbIdentifier,clusterName,collectorConnectionId\nXEPDB1,host-a,conn-1',
    );
    const csv = buildImportCsv({ csv: collected, targetRegion: 'us-east-1' });

    expect(parseCsv(csv).headers).toEqual([
      'dbIdentifier',
      'clusterName',
      'targetAWSRegion',
    ]);
  });

  it('preserves the header row when there is nothing collected', () => {
    const csv = buildImportCsv({
      csv: { headers: ['dbIdentifier'], rows: [] },
      targetRegion: 'us-east-1',
    });

    expect(csv).toBe('"dbIdentifier","targetAWSRegion"');
  });
});
