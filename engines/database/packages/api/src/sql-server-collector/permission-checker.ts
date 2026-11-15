/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  ICheckPermissionsOutput,
  IPermissionEntry,
} from '../schema/sqlserver-collector.js';
import { getConnection } from './connection-manager.js';
import { credentialStore } from './credential-store.js';
import { buildConnection } from './connection-helper.js';
import { runSqlInline, quoteSqlIdentifier } from './sqlcmd-executor.js';
import { discoverEnvironment } from './environment-discovery.js';

// ─── Permission Targets ─────────────────────────────────────────────────────
// SQL Server metadata collection reads server-scoped DMVs and catalog views.
// Access to most sys.dm_* views requires the server-level VIEW SERVER STATE
// permission; catalog views require VIEW ANY DEFINITION / VIEW ANY DATABASE.

export interface IPermissionTarget {
  /** The view or DMV to probe. */
  readonly view: string;
  /** Human-readable reason the collector needs it. */
  readonly purpose: string;
  /** Whether collection fails without it. */
  readonly required: boolean;
  /**
   * The server-level permission that grants access to this view. Used to build
   * the GRANT statement when the probe fails.
   */
  readonly grant: string;
  /**
   * Optional custom probe expression. Defaults to `SELECT COUNT(*) FROM <view>`.
   * Required for table-valued functions (e.g. sys.dm_io_virtual_file_stats),
   * which need arguments and otherwise raise a compile-time error that
   * TRY/CATCH cannot trap.
   */
  readonly probe?: string;
}

export const PERMISSION_TARGETS: ReadonlyArray<IPermissionTarget> = [
  {
    view: 'sys.databases',
    purpose: 'Database enumeration',
    required: true,
    grant: 'VIEW ANY DATABASE',
  },
  {
    view: 'sys.master_files',
    purpose: 'Database file sizing',
    required: true,
    grant: 'VIEW ANY DEFINITION',
  },
  {
    view: 'sys.dm_os_sys_info',
    purpose: 'CPU and memory sizing',
    required: true,
    grant: 'VIEW SERVER STATE',
  },
  {
    view: 'sys.dm_os_performance_counters',
    purpose: 'Performance metrics',
    required: true,
    grant: 'VIEW SERVER STATE',
  },
  {
    view: 'sys.dm_os_process_memory',
    purpose: 'Server memory utilization',
    required: true,
    grant: 'VIEW SERVER STATE',
  },
  {
    view: 'sys.dm_io_virtual_file_stats',
    purpose: 'IOPS and throughput metrics',
    required: true,
    grant: 'VIEW SERVER STATE',
    // Table-valued function: pass NULL,NULL to probe access to all files.
    probe: 'SELECT COUNT(*) FROM sys.dm_io_virtual_file_stats(NULL, NULL)',
  },
  {
    view: 'sys.configurations',
    purpose: 'Server configuration detection',
    required: true,
    grant: 'VIEW SERVER STATE',
  },
  {
    view: 'sys.server_principals',
    purpose: 'Login and role inspection',
    required: true,
    grant: 'VIEW ANY DEFINITION',
  },
  {
    view: 'sys.dm_hadr_availability_group_states',
    purpose: 'Always On AG detection',
    required: false,
    grant: 'VIEW SERVER STATE',
  },
  {
    view: 'sys.availability_groups',
    purpose: 'Always On AG configuration',
    required: false,
    grant: 'VIEW ANY DEFINITION',
  },
  {
    view: 'sys.dm_server_services',
    purpose: 'SQL Server service detection',
    required: false,
    grant: 'VIEW SERVER STATE',
  },
  {
    view: 'sys.dm_os_performance_counters',
    purpose: 'Buffer manager counters',
    required: false,
    grant: 'VIEW SERVER STATE',
  },
];

// ─── SQL Generation ─────────────────────────────────────────────────────────

/**
 * Matches a safe, unquoted SQL Server object reference: an optional schema and
 * an object name, each a plain identifier (letters, digits, underscore; not
 * starting with a digit). Deliberately rejects quoting, whitespace, statement
 * terminators, and anything else that could break out of the FROM clause.
 *
 * The `view` values in PERMISSION_TARGETS are hardcoded constants today, so
 * this is defence-in-depth: it guarantees the identifier interpolated into the
 * probe SQL below cannot be used for injection if the list is ever extended
 * (e.g. from external input) or this builder is reused elsewhere.
 */
const SAFE_OBJECT_NAME = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;

export function assertSafeViewName(view: string): void {
  if (!SAFE_OBJECT_NAME.test(view)) {
    throw new Error(
      `Unsafe permission target view name: ${JSON.stringify(view)}. ` +
        'Only plain dotted identifiers (e.g. sys.databases) are allowed.',
    );
  }
}

export function buildPermissionCheckSql(): string {
  const lines: string[] = ['SET NOCOUNT ON;', 'GO'];

  // De-duplicate by view name so each catalog view is probed once even if it
  // appears for multiple purposes above.
  const seen = new Set<string>();

  let probeIndex = 0;
  for (const target of PERMISSION_TARGETS) {
    if (seen.has(target.view)) {
      continue;
    }
    seen.add(target.view);

    // Validate the view name before interpolating it into SQL. When a custom
    // `probe` is supplied it is trusted verbatim (it is authored SQL, not data),
    // but the default probe interpolates the view name into the FROM clause.
    assertSafeViewName(target.view);
    const probe = target.probe ?? `SELECT COUNT(*) FROM ${target.view}`;

    // Use a monotonic index for the local variable name rather than deriving it
    // from the view name. This guarantees a unique, always-valid identifier and
    // avoids collisions between views that would sanitise to the same token
    // (e.g. sys.foo_bar vs sys.foo.bar).
    const varName = `@c_${probeIndex++}`;

    // Each probe is its own batch (terminated by GO). A compile-time error in
    // one probe — e.g. a wrong signature on a table-valued function — aborts
    // only that batch, not the whole permission check. TRY/CATCH additionally
    // traps run-time permission errors within a batch.
    lines.push(
      'BEGIN TRY',
      `  DECLARE ${varName} INT = (${probe});`,
      `  PRINT 'CHECK_OK=${target.view}';`,
      'END TRY',
      'BEGIN CATCH',
      `  PRINT 'CHECK_FAIL=${target.view}';`,
      'END CATCH;',
      'GO',
    );
  }

  return lines.join('\n');
}

// ─── Output Parsing ─────────────────────────────────────────────────────────

export function parsePermissionCheckOutput(
  stdout: string,
): ReadonlySet<string> {
  const granted = new Set<string>();

  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim();
    if (line.startsWith('CHECK_OK=')) {
      granted.add(line.slice(9));
    }
  }

  return granted;
}

// ─── GRANT Statement Builder ────────────────────────────────────────────────

export function buildMissingGrant(
  target: IPermissionTarget,
  username: string,
): string {
  // target.grant is a hardcoded permission constant; username is user input and
  // must be bracket-quoted with `]` escaped so it cannot break out of the
  // identifier (e.g. `user]; DROP LOGIN [sa]--`).
  return `GRANT ${target.grant} TO ${quoteSqlIdentifier(username)};`;
}

// ─── Public API ─────────────────────────────────────────────────────────────

export async function checkPermissions(input: {
  readonly connectionId: string;
}): Promise<ICheckPermissionsOutput> {
  const environment = await discoverEnvironment({
    connectionId: input.connectionId,
  });

  const config = await getConnection(input.connectionId);
  const creds = await credentialStore.getCredentials(input.connectionId);
  const connection = buildConnection(config, creds);

  const sql = buildPermissionCheckSql();
  const result = await runSqlInline(connection, sql, { timeout: 30_000 });
  const grantedSet = parsePermissionCheckOutput(result.stdout);

  const permissions: IPermissionEntry[] = PERMISSION_TARGETS.map((target) => ({
    view: target.view,
    purpose: target.purpose,
    required: target.required,
    granted: grantedSet.has(target.view),
  }));

  const allRequiredGranted = permissions
    .filter((p) => p.required)
    .every((p) => p.granted);

  // Emit one GRANT per distinct server-level permission needed by a missing
  // view, so operators run each grant once.
  const missingGrantSet = new Set<string>();
  for (const target of PERMISSION_TARGETS) {
    if (!grantedSet.has(target.view)) {
      missingGrantSet.add(buildMissingGrant(target, config.username));
    }
  }

  return {
    environment,
    permissions,
    allRequiredGranted,
    missingGrants: [...missingGrantSet],
  };
}
