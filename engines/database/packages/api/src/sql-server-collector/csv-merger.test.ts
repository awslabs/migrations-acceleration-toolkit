/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  parseCsvLine,
  parseCsv,
  formatCsvLine,
  discoverCsvFiles,
  mergeCsvFiles,
  SQLSERVER_COLLECTION_HEADERS,
} from './csv-merger.js';
import { SQLSERVER_CSV_FIELD_DEFS } from '../schema/sqlserver-inventory.js';

// ─── Temp Directory Helper ──────────────────────────────────────────────────

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'sqlserver-csv-merger-test-'),
  );
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function writeFixture(filename: string, content: string): Promise<void> {
  await fs.writeFile(path.join(tmpDir, filename), content);
}

const HEADER_LINE = SQLSERVER_COLLECTION_HEADERS.join(',');

/** Builds a data row with the given server name and blanks elsewhere. */
function makeRow(serverName: string): string {
  return SQLSERVER_COLLECTION_HEADERS.map((h) =>
    h === 'Server Name' ? serverName : '0',
  ).join(',');
}

// ─── parseCsvLine ───────────────────────────────────────────────────────────

describe('parseCsvLine', () => {
  it('splits simple comma-separated fields', () => {
    expect(parseCsvLine('a,b,c')).toEqual(['a', 'b', 'c']);
  });

  it('handles quoted fields with commas', () => {
    expect(parseCsvLine('a,"b,c",d')).toEqual(['a', 'b,c', 'd']);
  });

  it('handles escaped double quotes', () => {
    expect(parseCsvLine('a,"b""c",d')).toEqual(['a', 'b"c', 'd']);
  });

  it('handles empty fields', () => {
    expect(parseCsvLine('a,,c')).toEqual(['a', '', 'c']);
  });
});

// ─── parseCsv / formatCsvLine ─────────────────────────────────────────────────

describe('parseCsv', () => {
  it('parses headers and rows and skips empty lines', () => {
    const content = 'h1,h2\n\nv1,v2\n\n';
    const result = parseCsv(content);
    expect(result.headers).toEqual(['h1', 'h2']);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toEqual(['v1', 'v2']);
  });

  it('returns empty for empty content', () => {
    expect(parseCsv('')).toEqual({ headers: [], rows: [] });
  });
});

describe('formatCsvLine', () => {
  it('round-trips with parseCsvLine', () => {
    const original = ['hello', 'world, test', 'foo"bar'];
    expect(parseCsvLine(formatCsvLine(original))).toEqual(original);
  });
});

// ─── Header drift guard ───────────────────────────────────────────────────────

describe('SQLSERVER_COLLECTION_HEADERS drift', () => {
  it('matches the header line emitted by the collection SQL script', async () => {
    const scriptPath = path.join(
      __dirname,
      'scripts',
      'instance_collection.sql',
    );
    const script = await fs.readFile(scriptPath, 'utf-8');

    const match = script.match(/SELECT '(Server Name,[^']*)'/);
    expect(match).not.toBeNull();

    const scriptHeaders = match![1].split(',');
    expect(scriptHeaders).toEqual([...SQLSERVER_COLLECTION_HEADERS]);
  });

  it('every non-optional SQL Server CSV field is present in the header', () => {
    const headerSet = new Set(SQLSERVER_COLLECTION_HEADERS);
    const requiredHeaders = Object.entries(SQLSERVER_CSV_FIELD_DEFS)
      .filter(([, def]) => !def.optional)
      .map(([header]) => header);

    for (const header of requiredHeaders) {
      expect(headerSet.has(header)).toBe(true);
    }
  });
});

// ─── discoverCsvFiles ───────────────────────────────────────────────────────

describe('discoverCsvFiles', () => {
  it('discovers files by suffix pattern', async () => {
    await writeFixture('host1_default_sqlserver_instance_data.csv', 'h\n');
    await writeFixture('host2_default_sqlserver_instance_data.csv', 'h\n');

    const files = await discoverCsvFiles(tmpDir);
    expect(files).toHaveLength(2);
  });

  it('throws when no instance file found', async () => {
    await writeFixture('unrelated.csv', 'h\n');
    await expect(discoverCsvFiles(tmpDir)).rejects.toThrow(
      'No instance CSV found',
    );
  });
});

// ─── mergeCsvFiles ────────────────────────────────────────────────────────────

describe('mergeCsvFiles', () => {
  it('merges a single instance CSV', async () => {
    await writeFixture(
      'host1_default_sqlserver_instance_data.csv',
      `${HEADER_LINE}\n${makeRow('SVR1')}\n`,
    );

    const outputPath = await mergeCsvFiles(tmpDir);
    expect(outputPath).toContain('sqlserver_collection_merged.csv');

    const content = await fs.readFile(outputPath, 'utf-8');
    const merged = parseCsv(content);

    expect(merged.headers).toEqual([...SQLSERVER_COLLECTION_HEADERS]);
    expect(merged.rows).toHaveLength(1);
    const serverIdx = merged.headers.indexOf('Server Name');
    expect(merged.rows[0][serverIdx]).toBe('SVR1');
  });

  it('unions rows across multiple instance CSVs', async () => {
    await writeFixture(
      'host1_default_sqlserver_instance_data.csv',
      `${HEADER_LINE}\n${makeRow('SVR1')}\n`,
    );
    await writeFixture(
      'host2_default_sqlserver_instance_data.csv',
      `${HEADER_LINE}\n${makeRow('SVR2')}\n`,
    );

    const outputPath = await mergeCsvFiles(tmpDir);
    const merged = parseCsv(await fs.readFile(outputPath, 'utf-8'));

    expect(merged.rows).toHaveLength(2);
    const serverIdx = merged.headers.indexOf('Server Name');
    const names = merged.rows.map((r) => r[serverIdx]).sort();
    expect(names).toEqual(['SVR1', 'SVR2']);
  });

  it('re-orders columns when a source CSV uses a different header order', async () => {
    // Reverse the header order in the source; the merger must realign.
    const reversedHeaders = [...SQLSERVER_COLLECTION_HEADERS].reverse();
    const reversedRow = reversedHeaders.map((h) =>
      h === 'Server Name' ? 'SVR9' : '0',
    );
    await writeFixture(
      'host9_default_sqlserver_instance_data.csv',
      `${reversedHeaders.join(',')}\n${reversedRow.join(',')}\n`,
    );

    const outputPath = await mergeCsvFiles(tmpDir);
    const merged = parseCsv(await fs.readFile(outputPath, 'utf-8'));

    expect(merged.headers).toEqual([...SQLSERVER_COLLECTION_HEADERS]);
    const serverIdx = merged.headers.indexOf('Server Name');
    expect(merged.rows[0][serverIdx]).toBe('SVR9');
  });

  it('skips instance files with no data rows', async () => {
    await writeFixture(
      'host1_default_sqlserver_instance_data.csv',
      `${HEADER_LINE}\n`,
    );
    await writeFixture(
      'host2_default_sqlserver_instance_data.csv',
      `${HEADER_LINE}\n${makeRow('SVR2')}\n`,
    );

    const outputPath = await mergeCsvFiles(tmpDir);
    const merged = parseCsv(await fs.readFile(outputPath, 'utf-8'));
    expect(merged.rows).toHaveLength(1);
  });

  it('throws when no instance files have data', async () => {
    await writeFixture(
      'host1_default_sqlserver_instance_data.csv',
      `${HEADER_LINE}\n`,
    );

    await expect(mergeCsvFiles(tmpDir)).rejects.toThrow(
      'No instance CSV files with data found',
    );
  });
});
