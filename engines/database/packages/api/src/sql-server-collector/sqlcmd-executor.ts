/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { spawn } from 'node:child_process';

// ─── Types ──────────────────────────────────────────────────────────────────────

export interface ISqlCmdResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly errors: ReadonlyArray<{
    readonly code: string;
    readonly message: string;
  }>;
}

export interface ISqlCmdConnection {
  readonly username: string;
  readonly password: string;
  readonly host: string;
  readonly port: number;
  readonly instanceName?: string;
  readonly encrypt: boolean;
  readonly trustServerCertificate: boolean;
}

interface ISpawnOptions {
  readonly cwd?: string;
  readonly timeout?: number;
  readonly stdinData?: string;
}

// ─── SQL Identifier / Literal Quoting ─────────────────────────────────────────

/**
 * Quotes a value as a bracket-delimited T-SQL identifier, escaping any `]` by
 * doubling it (SQL Server's escape rule). Use for login/user names and other
 * identifiers built from user input, e.g. quoteSqlIdentifier("a]b") -> "[a]]b]".
 */
export function quoteSqlIdentifier(name: string): string {
  return `[${name.replace(/\]/g, ']]')}]`;
}

/**
 * Escapes a value for use inside a single-quoted T-SQL string literal by
 * doubling embedded single quotes.
 */
export function escapeSqlLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

// ─── Server Target ──────────────────────────────────────────────────────────────

/**
 * Builds the sqlcmd -S server value.
 * Named instances use "host\\instance"; the default instance uses "host,port".
 */
export function buildServerTarget(
  host: string,
  port: number,
  instanceName?: string,
): string {
  if (instanceName != null && instanceName.trim() !== '') {
    return `${host}\\${instanceName}`;
  }
  return `${host},${port}`;
}

/**
 * Builds the sqlcmd argument list for a SQL Server login connection.
 * Encryption/trust flags map to -N (encrypt) and -C (trust server certificate).
 */
export function buildSqlCmdArgs(connection: ISqlCmdConnection): string[] {
  const server = buildServerTarget(
    connection.host,
    connection.port,
    connection.instanceName,
  );

  const args = ['-S', server, '-U', connection.username];

  if (connection.encrypt) {
    args.push('-N');
  }
  if (connection.trustServerCertificate) {
    args.push('-C');
  }

  return args;
}

// ─── Error Parsing ──────────────────────────────────────────────────────────────

// sqlcmd surfaces server errors as "Msg <n>, Level <l>, State <s>" followed by
// the message text on the next line, and connectivity errors as "Sqlcmd: Error: ...".
const MSG_ERROR_RE = /^Msg\s+(\d+),\s*Level\s+\d+,\s*State\s+\d+/gm;
const SQLCMD_ERROR_RE = /^(Sqlcmd):\s*(.+)$/gm;

export function parseSqlServerErrors(
  text: string,
): Array<{ readonly code: string; readonly message: string }> {
  const errors: Array<{ readonly code: string; readonly message: string }> = [];
  const lines = text.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    MSG_ERROR_RE.lastIndex = 0;
    const msgMatch = MSG_ERROR_RE.exec(line);
    if (msgMatch !== null) {
      // The human-readable message usually appears on the following line.
      const detail = (lines[i + 1] ?? '').trim();
      errors.push({
        code: `Msg ${msgMatch[1]}`,
        message: detail !== '' ? detail : line.trim(),
      });
      continue;
    }

    SQLCMD_ERROR_RE.lastIndex = 0;
    const cmdMatch = SQLCMD_ERROR_RE.exec(line);
    if (cmdMatch !== null) {
      errors.push({ code: cmdMatch[1], message: cmdMatch[2].trim() });
    }
  }

  return errors;
}

// ─── Sqlcmd Availability Check ─────────────────────────────────────────────────

let sqlcmdVerified: Promise<void> | null = null;

function ensureSqlCmdAvailable(): Promise<void> {
  if (sqlcmdVerified != null) {
    return sqlcmdVerified;
  }

  sqlcmdVerified = new Promise<void>((resolve, reject) => {
    const proc = spawn('which', ['sqlcmd']);

    proc.on('error', (err) => {
      sqlcmdVerified = null;
      reject(
        new Error(
          `Failed to check for sqlcmd: ${err.message}. ` +
            'Ensure sqlcmd is installed and available on PATH.',
        ),
      );
    });

    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      sqlcmdVerified = null;
      reject(
        new Error(
          'sqlcmd is not installed or not found on PATH. ' +
            'Install the SQL Server command-line tools (mssql-tools) to use this feature.',
        ),
      );
    });
  });

  return sqlcmdVerified;
}

// ─── Internal Spawn Helper ──────────────────────────────────────────────────────

async function spawnSqlCmd(
  connection: ISqlCmdConnection,
  extraArgs: ReadonlyArray<string>,
  options?: ISpawnOptions,
): Promise<ISqlCmdResult> {
  await ensureSqlCmdAvailable();

  return new Promise<ISqlCmdResult>((resolve, reject) => {
    const proc = spawn(
      'sqlcmd',
      [...buildSqlCmdArgs(connection), ...extraArgs],
      {
        cwd: options?.cwd,
        env: { ...process.env, SQLCMDPASSWORD: connection.password },
      },
    );

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;

    // Guard so the promise settles exactly once. Without it a timeout that
    // fires and a subsequent (or prior) 'close' event would both settle the
    // promise: whichever ran second is silently dropped, which could mask a
    // real timeout when 'close' happens to win the race.
    let settled = false;
    const settle = (fn: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer != null) {
        clearTimeout(timer);
      }
      fn();
    };

    proc.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    proc.on('error', (err) => {
      settle(() => reject(err));
    });

    if (options?.timeout != null && options.timeout > 0) {
      timer = setTimeout(() => {
        settle(() => {
          proc.kill();
          reject(new Error(`sqlcmd timed out after ${options.timeout}ms`));
        });
      }, options.timeout);
    }

    proc.on('close', (code) => {
      settle(() => {
        const stdout = Buffer.concat(stdoutChunks).toString();
        const stderr = Buffer.concat(stderrChunks).toString();
        const errors = [
          ...parseSqlServerErrors(stdout),
          ...parseSqlServerErrors(stderr),
        ];

        resolve({ stdout, stderr, exitCode: code ?? 1, errors });
      });
    });

    if (options?.stdinData != null) {
      proc.stdin.write(options.stdinData);
      proc.stdin.end();
    }
  });
}

// ─── Public API ─────────────────────────────────────────────────────────────────

export function runSqlFile(
  connection: ISqlCmdConnection,
  sqlFilePath: string,
  options?: IResultWidthOptions & {
    readonly cwd?: string;
    readonly timeout?: number;
  },
): Promise<ISqlCmdResult> {
  return spawnSqlCmd(
    connection,
    ['-i', sqlFilePath, ...resultWidthArgs(options)],
    {
      cwd: options?.cwd,
      timeout: options?.timeout,
    },
  );
}

interface IResultWidthOptions {
  readonly untruncatedResults?: boolean;
}

function resultWidthArgs(options?: IResultWidthOptions): string[] {
  return options?.untruncatedResults ? ['-y', '0'] : [];
}

function withFinalBatchSeparator(sql: string): string {
  return `${sql}\nGO\n`;
}

export function runSqlInline(
  connection: ISqlCmdConnection,
  sql: string,
  options?: IResultWidthOptions & { readonly timeout?: number },
): Promise<ISqlCmdResult> {
  return spawnSqlCmd(connection, resultWidthArgs(options), {
    timeout: options?.timeout,
    stdinData: withFinalBatchSeparator(sql),
  });
}

/** @internal Exposed for testing only — resets the cached sqlcmd verification. */
export function _resetSqlCmdVerification(): void {
  sqlcmdVerified = null;
}
