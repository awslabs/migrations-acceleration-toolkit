/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'node:fs/promises';
import path from 'node:path';

// ─── Constants ──────────────────────────────────────────────────────────────

export const INSTANCE_SUFFIX = '_sqlserver_instance_data.csv';
const MERGED_FILENAME = 'sqlserver_collection_merged.csv';

/**
 * Canonical MAT SQL Server inventory column order. This MUST stay in lock-step
 * with the header line emitted by scripts/instance_collection.sql and with the
 * keys of SQLSERVER_CSV_FIELD_DEFS in schema/sqlserver-inventory.ts.
 *
 * The header-drift test in csv-merger.test.ts reads the SQL script and asserts
 * this array equals the script's header line.
 */
export const SQLSERVER_COLLECTION_HEADERS: ReadonlyArray<string> = [
  'Server Name',
  'SQL Server Current Edition',
  'SQL Server current Version',
  'Sql server Source',
  'SQL Server Replication',
  'Heterogeneous linked server',
  'Database Log Shipping',
  'FILESTREAM',
  'Resource Governor',
  'Service Broker Endpoints',
  'Non Standard Extended Proc',
  'TSQL Endpoints',
  'PolyBase',
  'File Table',
  'buffer Pool Extension',
  'Stretch DB',
  'Trust Worthy On',
  'Server Side Trigger',
  'R & Machine Learning',
  'Data Quality Services',
  'Policy Based Management',
  'CLR Enabled (only supported in Ver 2016)',
  'Free Check',
  'DB count Over 100',
  'Total DB Size in GB',
  'Total Storage(GB)',
  'Always ON AG enabled',
  'Always ON FCI enabled',
  'Server Role Desc',
  'Read Only Replica',
  'Online Indexes',
  'RDS Compatible',
  'RDS Custom Compatible',
  'EC2 Compatible',
  'Elasticache',
  'Enterprise Level Feature Used',
  'Logical CPU Count',
  'MaxMemorySettings GB',
  'Collection Time',
  'CPU Pressure Utilization(%)',
  'CPu95Percentile',
  'Total CPU Utilization(%)',
  'Server Memory Utlization%',
  'MAX_Totaliops',
  'MAX_ThroughPut(MB)',
  'MIN_Totaliops',
  'MIN_ThroughPut(MB)',
  'AVG_Totaliops',
  'AVG_ThroughPut(MB)',
  'SQl server edition',
  'DBCount',
  'DBTtoalSize(GB)',
  'Migration Databases',
];

// ─── CSV Parsing ────────────────────────────────────────────────────────────

/**
 * Parses a single CSV line respecting quoted fields.
 * Handles commas within double-quoted values.
 */
export function parseCsvLine(line: string): ReadonlyArray<string> {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];

    if (inQuotes) {
      if (char === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        current += char;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
      } else if (char === ',') {
        fields.push(current.trim());
        current = '';
      } else {
        current += char;
      }
    }
  }

  fields.push(current.trim());
  return fields;
}

/**
 * Parses full CSV content into headers and data rows.
 * Skips empty lines.
 */
export function parseCsv(content: string): {
  readonly headers: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
} {
  const lines = content
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = parseCsvLine(lines[0]);
  const rows = lines.slice(1).map(parseCsvLine);

  return { headers: [...headers], rows: rows.map((r) => [...r]) };
}

/**
 * Formats a row of fields into a CSV line.
 * Quotes fields that contain commas or double quotes.
 */
export function formatCsvLine(fields: ReadonlyArray<string>): string {
  return fields
    .map((f) => {
      if (f.includes(',') || f.includes('"') || f.includes('\n')) {
        return `"${f.replace(/"/g, '""')}"`;
      }
      return f;
    })
    .join(',');
}

// ─── File Discovery ─────────────────────────────────────────────────────────

export async function discoverCsvFiles(
  outputDir: string,
): Promise<ReadonlyArray<string>> {
  const entries = await fs.readdir(outputDir);
  const instanceFiles = entries.filter((f) => f.endsWith(INSTANCE_SUFFIX));

  if (instanceFiles.length === 0) {
    throw new Error(
      `No instance CSV found in ${outputDir} (expected *${INSTANCE_SUFFIX})`,
    );
  }

  return instanceFiles.sort();
}

// ─── Row Alignment ──────────────────────────────────────────────────────────

/**
 * Re-orders a source row to the canonical header order, so instance CSVs
 * collected with a slightly different column order still align. Missing
 * columns are emitted as empty strings.
 */
function alignRow(
  sourceHeaders: ReadonlyArray<string>,
  row: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const indexByHeader = new Map<string, number>();
  sourceHeaders.forEach((h, i) => indexByHeader.set(h, i));

  return SQLSERVER_COLLECTION_HEADERS.map((header) => {
    const idx = indexByHeader.get(header);
    return idx != null ? (row[idx] ?? '') : '';
  });
}

// ─── Merge ──────────────────────────────────────────────────────────────────

/**
 * Merges every discovered instance CSV in outputDir into a single MAT
 * inventory CSV. Each instance file contributes its data rows (typically one
 * row per SQL Server instance) under the canonical header.
 */
export async function mergeCsvFiles(outputDir: string): Promise<string> {
  const instanceFiles = await discoverCsvFiles(outputDir);

  const mergedLines: string[] = [formatCsvLine(SQLSERVER_COLLECTION_HEADERS)];
  let dataRowWritten = false;

  for (const file of instanceFiles) {
    const content = await fs.readFile(path.join(outputDir, file), 'utf-8');
    const parsed = parseCsv(content);

    if (parsed.headers.length === 0 || parsed.rows.length === 0) {
      continue;
    }

    for (const row of parsed.rows) {
      mergedLines.push(formatCsvLine(alignRow(parsed.headers, row)));
      dataRowWritten = true;
    }
  }

  if (!dataRowWritten) {
    throw new Error('No instance CSV files with data found for merging');
  }

  const outputPath = path.join(outputDir, MERGED_FILENAME);
  await fs.writeFile(outputPath, mergedLines.join('\n') + '\n');
  return outputPath;
}
