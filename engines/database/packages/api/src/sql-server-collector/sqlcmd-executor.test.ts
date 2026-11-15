/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';

// ─── Mock child_process ─────────────────────────────────────────────────────────

const mockSpawn = vi.fn();

vi.mock('node:child_process', () => ({
  spawn: (...args: unknown[]) => mockSpawn(...args),
}));

// ─── Fake ChildProcess helper ───────────────────────────────────────────────────

interface FakeProc extends EventEmitter {
  readonly stdout: EventEmitter;
  readonly stderr: EventEmitter;
  readonly stdin: {
    write: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
  };
  kill: ReturnType<typeof vi.fn>;
}

function createFakeProc(): FakeProc {
  const proc = new EventEmitter() as FakeProc;
  (proc as { stdout: EventEmitter }).stdout = new EventEmitter();
  (proc as { stderr: EventEmitter }).stderr = new EventEmitter();
  (proc as { stdin: FakeProc['stdin'] }).stdin = {
    write: vi.fn(),
    end: vi.fn(),
  };
  (proc as { kill: ReturnType<typeof vi.fn> }).kill = vi.fn();
  return proc;
}

function emitOutput(
  proc: FakeProc,
  stdout: string,
  stderr: string,
  exitCode: number,
): void {
  if (stdout) {
    proc.stdout.emit('data', Buffer.from(stdout));
  }
  if (stderr) {
    proc.stderr.emit('data', Buffer.from(stderr));
  }
  proc.emit('close', exitCode);
}

function setupSpawnWithWhichSuccess(): {
  sqlcmdProc: FakeProc;
  whenReady: Promise<void>;
} {
  const whichProc = createFakeProc();
  const sqlcmdProc = createFakeProc();

  const whenReady = new Promise<void>((resolve) => {
    mockSpawn.mockImplementation((cmd: string) => {
      if (cmd === 'which') {
        process.nextTick(() => whichProc.emit('close', 0));
        return whichProc;
      }
      resolve();
      return sqlcmdProc;
    });
  });

  return { sqlcmdProc, whenReady };
}

// ─── Import module under test ───────────────────────────────────────────────────

let buildServerTarget: (typeof import('./sqlcmd-executor.js'))['buildServerTarget'];
let buildSqlCmdArgs: (typeof import('./sqlcmd-executor.js'))['buildSqlCmdArgs'];
let parseSqlServerErrors: (typeof import('./sqlcmd-executor.js'))['parseSqlServerErrors'];
let runSqlFile: (typeof import('./sqlcmd-executor.js'))['runSqlFile'];
let runSqlInline: (typeof import('./sqlcmd-executor.js'))['runSqlInline'];
let quoteSqlIdentifier: (typeof import('./sqlcmd-executor.js'))['quoteSqlIdentifier'];
let escapeSqlLiteral: (typeof import('./sqlcmd-executor.js'))['escapeSqlLiteral'];
let _resetSqlCmdVerification: (typeof import('./sqlcmd-executor.js'))['_resetSqlCmdVerification'];

const CONN = {
  username: 'sa',
  password: 'secret',
  host: 'db.example.com',
  port: 1433,
  encrypt: true,
  trustServerCertificate: true,
} as const;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();

  const mod = await import('./sqlcmd-executor.js');
  buildServerTarget = mod.buildServerTarget;
  buildSqlCmdArgs = mod.buildSqlCmdArgs;
  parseSqlServerErrors = mod.parseSqlServerErrors;
  runSqlFile = mod.runSqlFile;
  runSqlInline = mod.runSqlInline;
  quoteSqlIdentifier = mod.quoteSqlIdentifier;
  escapeSqlLiteral = mod.escapeSqlLiteral;
  _resetSqlCmdVerification = mod._resetSqlCmdVerification;
});

// ─── quoteSqlIdentifier / escapeSqlLiteral ────────────────────────────────────

describe('quoteSqlIdentifier', () => {
  it('wraps a plain name in brackets', () => {
    expect(quoteSqlIdentifier('mat_collector')).toBe('[mat_collector]');
  });

  it('doubles closing brackets to prevent identifier break-out', () => {
    expect(quoteSqlIdentifier('a]b')).toBe('[a]]b]');
    expect(quoteSqlIdentifier('evil]; DROP LOGIN [sa]--')).toBe(
      '[evil]]; DROP LOGIN [sa]]--]',
    );
  });
});

describe('escapeSqlLiteral', () => {
  it('doubles single quotes', () => {
    expect(escapeSqlLiteral("a'b")).toBe("a''b");
    expect(escapeSqlLiteral("'; DROP")).toBe("''; DROP");
  });
});

// ─── buildServerTarget ────────────────────────────────────────────────────────

describe('buildServerTarget', () => {
  it('uses host,port for the default instance', () => {
    expect(buildServerTarget('db.example.com', 1433)).toBe(
      'db.example.com,1433',
    );
  });

  it('uses host\\instance for a named instance', () => {
    expect(buildServerTarget('db.example.com', 1433, 'SQLPROD')).toBe(
      'db.example.com\\SQLPROD',
    );
  });

  it('treats a blank instance name as the default instance', () => {
    expect(buildServerTarget('db.example.com', 1433, '   ')).toBe(
      'db.example.com,1433',
    );
  });
});

// ─── buildSqlCmdArgs ──────────────────────────────────────────────────────────

describe('buildSqlCmdArgs', () => {
  it('builds -S -U with encrypt and trust flags', () => {
    expect(buildSqlCmdArgs(CONN)).toEqual([
      '-S',
      'db.example.com,1433',
      '-U',
      'sa',
      '-N',
      '-C',
    ]);
  });

  it('omits -N and -C when encrypt/trust are false', () => {
    expect(
      buildSqlCmdArgs({
        ...CONN,
        encrypt: false,
        trustServerCertificate: false,
      }),
    ).toEqual(['-S', 'db.example.com,1433', '-U', 'sa']);
  });

  it('uses the named-instance server target', () => {
    const args = buildSqlCmdArgs({ ...CONN, instanceName: 'SQLPROD' });
    expect(args.slice(0, 2)).toEqual(['-S', 'db.example.com\\SQLPROD']);
  });
});

// ─── parseSqlServerErrors ─────────────────────────────────────────────────────

describe('parseSqlServerErrors', () => {
  it('extracts a Msg error with its detail on the next line', () => {
    const text =
      "Msg 18456, Level 14, State 1, Server DB, Line 1\nLogin failed for user 'sa'.";
    const errors = parseSqlServerErrors(text);
    expect(errors).toEqual([
      { code: 'Msg 18456', message: "Login failed for user 'sa'." },
    ]);
  });

  it('extracts a Sqlcmd connectivity error', () => {
    const text =
      'Sqlcmd: Error: Microsoft ODBC Driver: TCP Provider: Error code 0x2AF9.';
    const errors = parseSqlServerErrors(text);
    expect(errors).toEqual([
      {
        code: 'Sqlcmd',
        message:
          'Error: Microsoft ODBC Driver: TCP Provider: Error code 0x2AF9.',
      },
    ]);
  });

  it('returns empty array for clean output', () => {
    expect(parseSqlServerErrors('1\n\n(1 rows affected)')).toEqual([]);
  });

  it('handles multiple errors in one output', () => {
    const text = [
      'Msg 4060, Level 11, State 1',
      'Cannot open database requested by the login.',
      'Sqlcmd: Error: connection failure.',
    ].join('\n');
    const errors = parseSqlServerErrors(text);
    expect(errors).toHaveLength(2);
    expect(errors[0].code).toBe('Msg 4060');
    expect(errors[1].code).toBe('Sqlcmd');
  });
});

// ─── runSqlFile ─────────────────────────────────────────────────────────────────

describe('runSqlFile', () => {
  it('passes correct args to spawn', async () => {
    const { sqlcmdProc, whenReady } = setupSpawnWithWhichSuccess();

    const promise = runSqlFile(CONN, '/path/to/query.sql');
    await whenReady;
    emitOutput(sqlcmdProc, '', '', 0);
    await promise;

    expect(mockSpawn).toHaveBeenCalledWith(
      'sqlcmd',
      [
        '-S',
        'db.example.com,1433',
        '-U',
        'sa',
        '-N',
        '-C',
        '-i',
        '/path/to/query.sql',
      ],
      {
        cwd: undefined,
        env: expect.objectContaining({ SQLCMDPASSWORD: 'secret' }),
      },
    );
  });

  it('returns stdout, stderr, and exitCode', async () => {
    const { sqlcmdProc, whenReady } = setupSpawnWithWhichSuccess();

    const promise = runSqlFile(CONN, '/file.sql');
    await whenReady;
    emitOutput(sqlcmdProc, 'row1\nrow2\n', '', 0);
    const result = await promise;

    expect(result.stdout).toBe('row1\nrow2\n');
    expect(result.stderr).toBe('');
    expect(result.exitCode).toBe(0);
  });

  it('detects Msg errors in stdout and populates errors array', async () => {
    const { sqlcmdProc, whenReady } = setupSpawnWithWhichSuccess();

    const promise = runSqlFile(CONN, '/file.sql');
    await whenReady;
    emitOutput(
      sqlcmdProc,
      'Msg 208, Level 16, State 1\nInvalid object name.\n',
      '',
      1,
    );
    const result = await promise;

    expect(result.errors).toEqual([
      { code: 'Msg 208', message: 'Invalid object name.' },
    ]);
  });

  it('kills process and rejects on timeout', async () => {
    vi.useFakeTimers();

    const { sqlcmdProc, whenReady } = setupSpawnWithWhichSuccess();

    const promise = runSqlFile(CONN, '/file.sql', { timeout: 5000 });

    await whenReady;

    vi.advanceTimersByTime(5000);

    await expect(promise).rejects.toThrow('sqlcmd timed out after 5000ms');
    expect(sqlcmdProc.kill).toHaveBeenCalled();

    vi.useRealTimers();
  });

  it('stays rejected when close fires after a timeout (settle-once)', async () => {
    vi.useFakeTimers();

    const { sqlcmdProc, whenReady } = setupSpawnWithWhichSuccess();
    const promise = runSqlFile(CONN, '/file.sql', { timeout: 5000 });
    await whenReady;

    // Timeout fires first (rejects)...
    vi.advanceTimersByTime(5000);
    // ...then the killed process emits 'close', which must NOT flip the
    // already-settled promise to a resolved value.
    sqlcmdProc.stdout.emit('data', Buffer.from('late output'));
    sqlcmdProc.emit('close', 0);

    await expect(promise).rejects.toThrow('sqlcmd timed out after 5000ms');

    vi.useRealTimers();
  });

  it('does not throw a timeout after a fast close (settle-once)', async () => {
    vi.useFakeTimers();

    const { sqlcmdProc, whenReady } = setupSpawnWithWhichSuccess();
    const promise = runSqlFile(CONN, '/file.sql', { timeout: 5000 });
    await whenReady;

    // Process closes well before the timeout — the pending timer must be
    // cleared so it can never reject the already-resolved promise.
    emitOutput(sqlcmdProc, 'ok\n', '', 0);
    const result = await promise;
    expect(result.stdout).toBe('ok\n');

    // Advancing past the timeout must not produce an unhandled rejection.
    vi.advanceTimersByTime(10000);
    await Promise.resolve();

    vi.useRealTimers();
  });

  it('passes cwd option to spawn', async () => {
    const { sqlcmdProc, whenReady } = setupSpawnWithWhichSuccess();

    const promise = runSqlFile(CONN, '/file.sql', { cwd: '/work' });
    await whenReady;
    emitOutput(sqlcmdProc, '', '', 0);
    await promise;

    expect(mockSpawn).toHaveBeenCalledWith(
      'sqlcmd',
      expect.any(Array),
      expect.objectContaining({ cwd: '/work' }),
    );
  });
});

// ─── runSqlInline ───────────────────────────────────────────────────────────────

describe('runSqlInline', () => {
  it('writes SQL to stdin ending in GO, since sqlcmd only runs a batch at GO', async () => {
    const { sqlcmdProc, whenReady } = setupSpawnWithWhichSuccess();

    const promise = runSqlInline(CONN, 'SELECT 1;');
    await whenReady;
    emitOutput(sqlcmdProc, '1\n', '', 0);
    const result = await promise;

    expect(sqlcmdProc.stdin.write).toHaveBeenCalledWith('SELECT 1;\nGO\n');
    expect(sqlcmdProc.stdin.end).toHaveBeenCalled();
    expect(result.stdout).toBe('1\n');
    expect(result.exitCode).toBe(0);
  });

  it('spawns with the connection args and the password only in SQLCMDPASSWORD', async () => {
    const { sqlcmdProc, whenReady } = setupSpawnWithWhichSuccess();

    const promise = runSqlInline(CONN, 'SELECT 1;');
    await whenReady;
    emitOutput(sqlcmdProc, '', '', 0);
    await promise;

    expect(mockSpawn).toHaveBeenCalledWith(
      'sqlcmd',
      ['-S', 'db.example.com,1433', '-U', 'sa', '-N', '-C'],
      {
        cwd: undefined,
        env: expect.objectContaining({ SQLCMDPASSWORD: 'secret' }),
      },
    );
  });
});

// ─── sqlcmd availability check ────────────────────────────────────────────────

describe('sqlcmd availability check', () => {
  it('rejects runSqlFile when sqlcmd is not found on PATH', async () => {
    const whichProc = createFakeProc();
    mockSpawn.mockReturnValue(whichProc);

    const promise = runSqlFile(CONN, '/file.sql');
    whichProc.emit('close', 1);

    await expect(promise).rejects.toThrow(
      'sqlcmd is not installed or not found on PATH',
    );
  });

  it('rejects when spawn errors (ENOENT)', async () => {
    const whichProc = createFakeProc();
    mockSpawn.mockReturnValue(whichProc);

    const promise = runSqlInline(CONN, 'SELECT 1;');
    whichProc.emit('error', new Error('spawn which ENOENT'));

    await expect(promise).rejects.toThrow('Failed to check for sqlcmd');
  });

  it('caches successful verification across calls', async () => {
    const { sqlcmdProc: proc1, whenReady: ready1 } =
      setupSpawnWithWhichSuccess();
    const promise1 = runSqlFile(CONN, '/file.sql');
    await ready1;
    emitOutput(proc1, '', '', 0);
    await promise1;

    const whichCallCount = mockSpawn.mock.calls.filter(
      (call: unknown[]) => call[0] === 'which',
    ).length;
    expect(whichCallCount).toBe(1);

    const proc2 = createFakeProc();
    mockSpawn.mockReturnValue(proc2);

    const promise2 = runSqlFile(CONN, '/file2.sql');
    await Promise.resolve();
    emitOutput(proc2, '', '', 0);
    await promise2;

    const whichCallCountAfter = mockSpawn.mock.calls.filter(
      (call: unknown[]) => call[0] === 'which',
    ).length;
    expect(whichCallCountAfter).toBe(1);
  });

  it('retries verification after failure via _resetSqlCmdVerification', async () => {
    const whichProc1 = createFakeProc();
    mockSpawn.mockReturnValue(whichProc1);

    const promise1 = runSqlFile(CONN, '/file.sql');
    whichProc1.emit('close', 1);
    await expect(promise1).rejects.toThrow('sqlcmd is not installed');

    _resetSqlCmdVerification();

    const { sqlcmdProc, whenReady } = setupSpawnWithWhichSuccess();
    const promise2 = runSqlFile(CONN, '/file.sql');
    await whenReady;
    emitOutput(sqlcmdProc, 'ok', '', 0);
    const result = await promise2;

    expect(result.stdout).toBe('ok');
  });
});
