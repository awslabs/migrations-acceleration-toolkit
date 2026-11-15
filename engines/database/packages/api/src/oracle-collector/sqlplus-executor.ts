/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { spawn } from 'node:child_process';

// ─── Types ──────────────────────────────────────────────────────────────────────

export interface ISqlPlusResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly errors: ReadonlyArray<{
    readonly code: string;
    readonly message: string;
  }>;
}

interface ISpawnOptions {
  readonly cwd?: string;
  readonly timeout?: number;
  readonly stdinData?: string;
}

// ─── Connect String ─────────────────────────────────────────────────────────────
//
// Every component below is interpolated into the `CONNECT <connectString>` line
// that {@link buildConnectPrologue} writes to sqlplus's stdin. SQL*Plus reads
// that stdin as a script, so a newline inside any component ends the CONNECT
// statement and whatever follows is executed as a further SQL*Plus command —
// `HOST` among them, which runs a shell. One poisoned component is therefore
// command execution on the MAT worker, with the worker's credentials.
//
// Reachable rather than theoretical. The components come from a Secrets Manager
// secret the customer populates by hand post-deploy
// (`<projectName>-source-db-credentials`, every field a plain `z.string()`) and,
// on the Target side, from CloudFormation stack outputs read back at run time
// (`EndpointAddress`/`EndpointPort`, via `buildTargetConnectString`). Nothing
// between those sources and here constrains the values.
//
// Guarding in this one function is deliberate: it is the only way the codebase
// builds a connect string, so all nine call sites — the collector, the execution
// Export/Import tasks and the Phase 9 validation — are covered at once,
// including any added later.
//
// Rejecting, not escaping: a component that fails these checks could not have
// worked anyway. `user/pass@host:port/service` has no quoting to escape into —
// a `/` or `@` terminates a field wherever it appears, and `(`/`)`/`=` inside a
// service name breaks the DESCRIPTION form. Accepting such a value by escaping
// it would only move the failure into sqlplus, where the error says far less.
// This matches how datapump-plsql-templates.ts already treats the values it
// interpolates (`573a880`), which closed the sibling PL/SQL path but not this
// one.

/**
 * An Oracle username. `#` is allowed after the first character, which also
 * admits a CDB common user (`C##mat_collector`) without a special case.
 * Bounded at 128 to match Oracle's identifier limit. Quoted identifiers
 * (`"my user"`) are unsupported — nothing in MAT creates one.
 */
const CONNECT_USERNAME_RE = /^[A-Za-z][A-Za-z0-9_$#]{0,127}$/;

/**
 * A password must be printable ASCII with no space…
 *
 * Two checks rather than one character class, because a class that carves four
 * characters out of `\x21-\x7E` by range arithmetic is not something a reviewer
 * can verify at a glance. This half is what rejects a newline.
 */
const PRINTABLE_ASCII_NO_SPACE_RE = /^[\x21-\x7E]+$/;

/**
 * …and must contain none of these.
 *
 * The same four characters RDS for Oracle forbids in a master password, so no
 * password MAT itself provisions can fail this. For a customer-supplied Source
 * password they are exactly what the Easy Connect form cannot carry: `/` and
 * `@` are its field separators, so such a password never authenticated through
 * this path to begin with.
 */
const PASSWORD_FORBIDDEN_RE = /["'/@]/;

/**
 * A DNS host name or an IPv4 literal. An IPv6 literal is rejected: Easy Connect
 * requires it bracketed (`[::1]:1521/svc`) and this builder emits no brackets,
 * so it has never produced a working connect string for one.
 */
const CONNECT_HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,253}[A-Za-z0-9])?$/;

/**
 * An Oracle service name or SID. Dots are allowed because a service name is
 * routinely domain-qualified (`orcl.example.com`); `(`, `)` and `=` are not,
 * since they are the DESCRIPTION form's own syntax.
 */
const CONNECT_VALUE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/**
 * Reports a rejected component without quoting it.
 *
 * The offending value is deliberately absent from the message. One of these
 * components is the password, these errors propagate into task output that MAT
 * persists and renders, and `0ab9bda` removed the same credential from argv for
 * that reason. Naming the component and the expected form is enough to fix a bad
 * secret without putting the secret into an error object.
 */
function rejectConnectComponent(what: string, expected: string): never {
  throw new Error(
    `Invalid ${what} for the Oracle connect string — expected ${expected}. ` +
      'The value is not quoted here because the password is one of these components; ' +
      'check the DB credentials secret and the RDS stack outputs the connect string is built from. ' +
      'A value outside the accepted form is rejected rather than escaped, because the CONNECT line ' +
      'is written to sqlplus on stdin, where a newline in a component starts a new SQL*Plus command.',
  );
}

function assertConnectComponent(
  what: string,
  value: string,
  re: RegExp,
  expected: string,
): void {
  if (!re.test(value)) {
    rejectConnectComponent(what, expected);
  }
}

function assertConnectPassword(password: string): void {
  if (!PRINTABLE_ASCII_NO_SPACE_RE.test(password)) {
    rejectConnectComponent(
      'password',
      'one or more printable ASCII characters with no space, tab or newline',
    );
  }
  if (PASSWORD_FORBIDDEN_RE.test(password)) {
    rejectConnectComponent(
      'password',
      'a password containing none of `/`, `\'`, `"`, `@` — the four characters RDS for Oracle ' +
        'also forbids in a master password, and the separators this connect string is built from',
    );
  }
}

/**
 * Unlike the others this one quotes what it received: `port` is typed `number`,
 * so it can never be the password, and the value is the whole diagnosis. A
 * missing or non-numeric CloudFormation output arrives as the `NaN` from
 * `Number(undefined)` rather than as a malformed string.
 */
function assertConnectPort(port: number): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `Invalid port ${port} for the Oracle connect string — expected an integer between 1 and 65535. ` +
        'NaN here means the value was missing or non-numeric before conversion, which is what a Target ' +
        'RDS stack that published no `EndpointPort` output looks like from this side.',
    );
  }
}

export function buildConnectString(
  username: string,
  password: string,
  host: string,
  port: number,
  connectType: 'SID' | 'SERVICE_NAME',
  connectValue: string,
): string {
  assertConnectComponent(
    'username',
    username,
    CONNECT_USERNAME_RE,
    'an Oracle identifier: a letter, then up to 127 letters, digits, `_`, `$` or `#`',
  );
  assertConnectPassword(password);
  assertConnectComponent(
    'host',
    host,
    CONNECT_HOST_RE,
    'a DNS host name or IPv4 address: letters, digits, `.` and `-`, beginning and ending alphanumeric',
  );
  assertConnectPort(port);
  assertConnectComponent(
    'connect value',
    connectValue,
    CONNECT_VALUE_RE,
    'an Oracle service name or SID: a letter or digit, then up to 127 letters, digits, `.`, `_` or `-`',
  );

  // The parameter type already says this. It is re-checked because the values
  // arrive from a secret parsed at run time, which makes the type a claim about
  // the source rather than a guarantee about the value — and an unrecognised
  // `connectType` would otherwise fall through to the DESCRIPTION branch and
  // silently connect by SID.
  if (connectType !== 'SERVICE_NAME' && connectType !== 'SID') {
    throw new Error(
      `Invalid connect type '${String(connectType)}' for the Oracle connect string — ` +
        'expected `SERVICE_NAME` or `SID`.',
    );
  }

  if (connectType === 'SERVICE_NAME') {
    return `${username}/${password}@${host}:${port}/${connectValue}`;
  }

  return (
    `${username}/${password}@` +
    `(DESCRIPTION=` +
    `(ADDRESS=(PROTOCOL=TCP)(HOST=${host})(PORT=${port}))` +
    `(CONNECT_DATA=(SID=${connectValue})))`
  );
}

// ─── Error Parsing ──────────────────────────────────────────────────────────────

const ORA_ERROR_RE = /^(ORA-\d{5}|SP2-\d{4}):\s*(.+)$/gm;

export function parseOracleErrors(
  text: string,
): Array<{ readonly code: string; readonly message: string }> {
  const errors: Array<{ readonly code: string; readonly message: string }> = [];
  let match: RegExpExecArray | null;

  while ((match = ORA_ERROR_RE.exec(text)) !== null) {
    errors.push({ code: match[1], message: match[2] });
  }

  return errors;
}

// ─── Sqlplus Availability Check ──────────────────────────────────────────────────

let sqlplusVerified: Promise<void> | null = null;

function ensureSqlPlusAvailable(): Promise<void> {
  if (sqlplusVerified != null) {
    return sqlplusVerified;
  }

  sqlplusVerified = new Promise<void>((resolve, reject) => {
    const proc = spawn('which', ['sqlplus']);

    proc.on('error', (err) => {
      sqlplusVerified = null;
      reject(
        new Error(
          `Failed to check for sqlplus: ${err.message}. ` +
            'Ensure sqlplus is installed and available on PATH.',
        ),
      );
    });

    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      sqlplusVerified = null;
      reject(
        new Error(
          'sqlplus is not installed or not found on PATH. ' +
            'Install Oracle Instant Client to use this feature.',
        ),
      );
    });
  });

  return sqlplusVerified;
}

// ─── Credential Hand-off ────────────────────────────────────────────────────────

/**
 * The only argv SQL*Plus is ever given: silent, no re-prompt on a failed logon,
 * and started with no credential at all. Everything else — the CONNECT included —
 * arrives on stdin. See {@link buildConnectPrologue}.
 */
const NOLOG_ARGS: ReadonlyArray<string> = ['-S', '-L', '/nolog'];

/**
 * The SQL*Plus prologue that authenticates the session, for prepending to the
 * script on stdin.
 *
 * A connect string contains the password, so it must never become a command-line
 * argument: `sqlplus -S <user>/<pw>@host/svc` publishes the credential in the
 * process's argv, where anything able to read `/proc/<pid>/cmdline` or run `ps`
 * in the same container can take it — including for the Target RDS master user.
 * `sqlplus` also offers no flag to read a password from a file or an env var, so
 * the only way to keep it out of argv is to start with `/nolog` (no credential,
 * no connection) and issue `CONNECT` as the first SQL statement, which arrives
 * over stdin like the rest of the script. That is the same idiom the operator
 * runbook mandates for hand-run SQL*Plus.
 *
 * `-L` (see the callers) stops SQL*Plus re-prompting for credentials on a failed
 * logon: without it a rejected CONNECT waits on a terminal that is not there,
 * and the call hangs until its timeout instead of returning ORA-01017.
 *
 * The `WHENEVER` pair brackets the CONNECT rather than covering the whole
 * script, and both halves are load-bearing:
 *
 *  - Before: a failed CONNECT is not a fatal condition to SQL*Plus. It reports
 *    ORA-01017, runs the rest of the script unauthenticated (every statement
 *    failing SP2-0640 "Not connected") and exits 0 — so an authentication
 *    failure would arrive as success. Measured: exit 0 without this, exit 1
 *    with it, matching what the old argv form returned.
 *  - After: restoring CONTINUE is what keeps that strictness scoped to the
 *    logon. Left at EXIT FAILURE, the first per-statement ORA would abort the
 *    script, which would silently break every caller that reads from an
 *    optional view and tolerates the ORA to carry on (the collector scripts do
 *    exactly this). Measured: with EXIT FAILURE still in force, a statement
 *    after a deliberate ORA-00942 never ran; with CONTINUE restored, it did.
 *
 * `SET ECHO OFF` keeps the CONNECT line itself from being echoed into stdout,
 * which matters beyond tidiness: `parseOracleErrors` scans stdout and stderr,
 * and both are interpolated into thrown error messages by several execution
 * tasks, so an echoed prologue would put the password into MAT's own error
 * objects. Verified against a live instance: the password appears nowhere in
 * the captured output.
 */
function buildConnectPrologue(connectString: string): string {
  return [
    'SET ECHO OFF',
    'WHENEVER SQLERROR EXIT FAILURE',
    'WHENEVER OSERROR EXIT FAILURE',
    `CONNECT ${connectString}`,
    'WHENEVER SQLERROR CONTINUE',
    'WHENEVER OSERROR CONTINUE',
    '',
  ].join('\n');
}

// ─── Internal Spawn Helper ──────────────────────────────────────────────────────

async function spawnSqlPlus(
  args: ReadonlyArray<string>,
  options?: ISpawnOptions,
): Promise<ISqlPlusResult> {
  await ensureSqlPlusAvailable();

  return new Promise<ISqlPlusResult>((resolve, reject) => {
    const proc = spawn('sqlplus', [...args], { cwd: options?.cwd });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    proc.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    proc.on('error', (err) => {
      reject(err);
    });

    let timer: ReturnType<typeof setTimeout> | undefined;

    if (options?.timeout != null && options.timeout > 0) {
      timer = setTimeout(() => {
        proc.kill();
        reject(new Error(`sqlplus timed out after ${options.timeout}ms`));
      }, options.timeout);
    }

    proc.on('close', (code) => {
      if (timer != null) {
        clearTimeout(timer);
      }

      const stdout = Buffer.concat(stdoutChunks).toString();
      const stderr = Buffer.concat(stderrChunks).toString();
      const errors = [
        ...parseOracleErrors(stdout),
        ...parseOracleErrors(stderr),
      ];

      resolve({ stdout, stderr, exitCode: code ?? 1, errors });
    });

    if (options?.stdinData != null) {
      proc.stdin.write(options.stdinData);
      proc.stdin.end();
    }
  });
}

// ─── Public API ─────────────────────────────────────────────────────────────────

export function runSqlFile(
  connectString: string,
  sqlFilePath: string,
  options?: { readonly cwd?: string; readonly timeout?: number },
): Promise<ISqlPlusResult> {
  // The script is invoked with `@` from stdin rather than from argv, because argv
  // is where the credential used to live and stdin is now the only channel into
  // this session. Double quotes let the path hold spaces. The trailing EXIT only
  // matters for a script that does not end with one of its own.
  return spawnSqlPlus(NOLOG_ARGS, {
    cwd: options?.cwd,
    timeout: options?.timeout,
    stdinData: `${buildConnectPrologue(connectString)}@"${sqlFilePath}"\nEXIT;\n`,
  });
}

export function runSqlInline(
  connectString: string,
  sql: string,
  options?: { readonly timeout?: number },
): Promise<ISqlPlusResult> {
  return spawnSqlPlus(NOLOG_ARGS, {
    timeout: options?.timeout,
    stdinData: `${buildConnectPrologue(connectString)}${sql}`,
  });
}

/** @internal Exposed for testing only — resets the cached sqlplus verification. */
export function _resetSqlPlusVerification(): void {
  sqlplusVerified = null;
}
