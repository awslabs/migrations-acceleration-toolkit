/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * CSV helpers shared by the Oracle and SQL Server data collectors. Both
 * collectors download a `collection.csv` from the engine, let the user review
 * it, and then upload it back as a new Discovery inventory revision.
 */

export interface CsvRow {
  [key: string]: string;
}

export interface CollectionCsv {
  headers: string[];
  rows: CsvRow[];
}

export interface RegionOption {
  value: string;
  label: string;
}

// ─── AWS Regions ──────────────────────────────────────────────────────────────

export const AWS_REGIONS: RegionOption[] = [
  { value: 'us-east-1', label: 'US East (N. Virginia)' },
  { value: 'us-east-2', label: 'US East (Ohio)' },
  { value: 'us-west-1', label: 'US West (N. California)' },
  { value: 'us-west-2', label: 'US West (Oregon)' },
  { value: 'ap-southeast-1', label: 'Asia Pacific (Singapore)' },
  { value: 'ap-southeast-2', label: 'Asia Pacific (Sydney)' },
  { value: 'ap-northeast-1', label: 'Asia Pacific (Tokyo)' },
  { value: 'ap-northeast-2', label: 'Asia Pacific (Seoul)' },
  { value: 'ap-south-1', label: 'Asia Pacific (Mumbai)' },
  { value: 'eu-west-1', label: 'Europe (Ireland)' },
  { value: 'eu-west-2', label: 'Europe (London)' },
  { value: 'eu-central-1', label: 'Europe (Frankfurt)' },
  { value: 'ca-central-1', label: 'Canada (Central)' },
  { value: 'sa-east-1', label: 'South America (Sao Paulo)' },
];

// ─── Parse / serialize ────────────────────────────────────────────────────────

/**
 * Splits one CSV line into fields, keeping commas inside double-quoted fields
 * and unescaping `""`. List columns such as `Migration Schemas` and
 * `Feature Usage` arrive quoted (`"CO, HR, SH"`); a plain `split(',')` breaks
 * them apart and shifts every later column.
 */
function parseCsvLine(line: string): string[] {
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
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }

  fields.push(current.trim());
  return fields;
}

export function parseCsv(csvContent: string): CollectionCsv {
  const lines = csvContent.trim().split('\n');
  if (lines.length === 0) return { headers: [], rows: [] };

  const headers = parseCsvLine(lines[0]);
  const rows = lines.slice(1).map((line) => {
    const values = parseCsvLine(line);
    const row: CsvRow = {};
    headers.forEach((header, idx) => {
      row[header] = values[idx] || '';
    });
    return row;
  });

  return { headers, rows };
}

export function serializeCsv(headers: string[], rows: CsvRow[]): string {
  const headerLine = headers.map((h) => `"${h}"`).join(',');
  const dataLines = rows.map((row) =>
    headers.map((h) => `"${(row[h] || '').replace(/"/g, '""')}"`).join(','),
  );
  return [headerLine, ...dataLines].join('\n');
}

// ─── Import payload ───────────────────────────────────────────────────────────

/** Column the engine adds to each row of a combined collection CSV, naming the
 * connection the row came from. It is not an inventory field, so it is never
 * uploaded: the upload would keep it as an annotation column. */
export const COLLECTOR_CONNECTION_ID_COLUMN = 'collectorConnectionId';

export interface BuildImportCsvOptions {
  /** The collected data as downloaded from the engine. */
  csv: CollectionCsv;
  /** Region chosen in the review step, written to every row. */
  targetRegion: string;
  /**
   * Cluster-name overrides keyed by `dbIdentifier`. Omit for collectors whose
   * review step does not expose cluster-name editing.
   */
  clusterNameEdits?: Record<string, string>;
}

/**
 * Applies the review step's edits to the collected CSV and serializes it for
 * upload. `targetAWSRegion` is added by the UI, so its header is appended when
 * the collection itself did not produce one.
 */
export function buildImportCsv({
  csv,
  targetRegion,
  clusterNameEdits,
}: BuildImportCsvOptions): string {
  const rows = csv.rows.map((row) => {
    const edits: CsvRow = { targetAWSRegion: targetRegion };
    const editedName = clusterNameEdits?.[row.dbIdentifier];
    if (editedName !== undefined) {
      edits.clusterName = editedName;
    }
    return { ...row, ...edits };
  });

  const collected = csv.headers.filter(
    (h) => h !== COLLECTOR_CONNECTION_ID_COLUMN,
  );
  const headers = collected.includes('targetAWSRegion')
    ? collected
    : [...collected, 'targetAWSRegion'];

  return serializeCsv(headers, rows);
}
