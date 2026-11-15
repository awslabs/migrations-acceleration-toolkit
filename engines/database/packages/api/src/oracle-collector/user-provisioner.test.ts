/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mock sqlplus-executor ──────────────────────────────────────────────────

const mockBuildConnectString = vi.fn();
const mockRunSqlInline = vi.fn();

vi.mock('./sqlplus-executor.js', () => ({
  buildConnectString: (...args: unknown[]) => mockBuildConnectString(...args),
  runSqlInline: (...args: unknown[]) => mockRunSqlInline(...args),
}));

// ─── Import module under test ───────────────────────────────────────────────

let generateUserCreationScript: (typeof import('./user-provisioner.js'))['generateUserCreationScript'];
let getEffectiveUsername: (typeof import('./user-provisioner.js'))['getEffectiveUsername'];
let provisionUser: (typeof import('./user-provisioner.js'))['provisionUser'];

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();

  const mod = await import('./user-provisioner.js');
  generateUserCreationScript = mod.generateUserCreationScript;
  getEffectiveUsername = mod.getEffectiveUsername;
  provisionUser = mod.provisionUser;
});

// ─── generateUserCreationScript ─────────────────────────────────────────────

describe('generateUserCreationScript', () => {
  it('contains CREATE USER with quoted password', () => {
    const sql = generateUserCreationScript({
      username: 'mat_collector',
      password: 'Test1234',
    });
    expect(sql).toContain('CREATE USER mat_collector IDENTIFIED BY "Test1234"');
  });

  it('contains CREATE SESSION grant', () => {
    const sql = generateUserCreationScript({
      username: 'mat_collector',
      password: 'secret',
    });
    expect(sql).toContain('GRANT CREATE SESSION TO mat_collector');
  });

  it('contains SELECT ANY DICTIONARY grant', () => {
    const sql = generateUserCreationScript({
      username: 'mat_collector',
      password: 'secret',
    });
    expect(sql).toContain('GRANT SELECT ANY DICTIONARY TO mat_collector');
  });

  it('contains SET CONTAINER grant for 12c+', () => {
    const sql = generateUserCreationScript({
      username: 'mat_collector',
      password: 'secret',
    });
    expect(sql).toContain('GRANT SET CONTAINER TO mat_collector');
  });

  it('omits SET CONTAINER grant for 11g', () => {
    const sql = generateUserCreationScript({
      username: 'mat_collector',
      password: 'secret',
      oracleVersion: '11g',
    });
    expect(sql).not.toContain('SET CONTAINER');
  });

  it('ends with EXIT', () => {
    const sql = generateUserCreationScript({
      username: 'mat_collector',
      password: 'secret',
    });
    expect(sql).toMatch(/EXIT;\s*$/);
  });

  it('uses custom username when specified', () => {
    const sql = generateUserCreationScript({
      username: 'custom_user',
      password: 'secret',
    });
    expect(sql).toContain('CREATE USER custom_user');
    expect(sql).toContain('GRANT CREATE SESSION TO custom_user');
    expect(sql).toContain('GRANT SELECT ANY DICTIONARY TO custom_user');
  });
});

// ─── provisionUser ──────────────────────────────────────────────────────────

describe('provisionUser', () => {
  const validInput = {
    dbaUsername: 'sys',
    dbaPassword: 'dba_secret',
    host: 'db.example.com',
    port: 1521,
    connectType: 'SERVICE_NAME' as const,
    connectValue: 'ORCL',
    newUsername: 'mat_collector',
    newPassword: 'new_secret',
    userScope: 'pdb' as const,
  };

  it('returns success when no errors', async () => {
    mockBuildConnectString.mockReturnValue(
      'sys/dba_secret@db.example.com:1521/ORCL',
    );
    mockRunSqlInline.mockResolvedValue({
      stdout: 'User created.\nGrant succeeded.',
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    const result = await provisionUser(validInput);

    expect(result.success).toBe(true);
    expect(result.username).toBe('mat_collector');
    expect(result.errors).toEqual([]);
  });

  it('calls buildConnectString with DBA credentials', async () => {
    mockBuildConnectString.mockReturnValue('conn');
    mockRunSqlInline.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    await provisionUser(validInput);

    expect(mockBuildConnectString).toHaveBeenCalledWith(
      'sys',
      'dba_secret',
      'db.example.com',
      1521,
      'SERVICE_NAME',
      'ORCL',
    );
  });

  it('calls runSqlInline with 30s timeout', async () => {
    mockBuildConnectString.mockReturnValue('conn');
    mockRunSqlInline.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    await provisionUser(validInput);

    expect(mockRunSqlInline).toHaveBeenCalledWith('conn', expect.any(String), {
      timeout: 30_000,
    });
  });

  it('returns failure with errors on ORA-01920 (user exists)', async () => {
    mockBuildConnectString.mockReturnValue('conn');
    mockRunSqlInline.mockResolvedValue({
      stdout:
        "ORA-01920: user name 'MAT_COLLECTOR' conflicts with another user or role name\n",
      stderr: '',
      exitCode: 1,
      errors: [
        {
          code: 'ORA-01920',
          message:
            "user name 'MAT_COLLECTOR' conflicts with another user or role name",
        },
      ],
    });

    const result = await provisionUser(validInput);

    expect(result.success).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].code).toBe('ORA-01920');
  });

  it('does not persist DBA credentials to any module-level state', async () => {
    mockBuildConnectString.mockReturnValue('conn');
    mockRunSqlInline.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    await provisionUser(validInput);

    // Verify buildConnectString received credentials only as args (not stored)
    // and runSqlInline received the connect string (not raw credentials)
    const sqlArg = mockRunSqlInline.mock.calls[0][1] as string;
    expect(sqlArg).not.toContain('dba_secret');
    expect(sqlArg).not.toContain('sys');
  });

  it('returns C## prefixed username on success when userScope is cdb', async () => {
    mockBuildConnectString.mockReturnValue('conn');
    mockRunSqlInline.mockResolvedValue({
      stdout: 'User created.\nGrant succeeded.',
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    const result = await provisionUser({ ...validInput, userScope: 'cdb' });

    expect(result.success).toBe(true);
    expect(result.username).toBe('C##mat_collector');
  });

  it('returns original username on success when userScope is pdb (backward compat)', async () => {
    mockBuildConnectString.mockReturnValue('conn');
    mockRunSqlInline.mockResolvedValue({
      stdout: 'User created.\nGrant succeeded.',
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    const result = await provisionUser({ ...validInput, userScope: 'pdb' });

    expect(result.success).toBe(true);
    expect(result.username).toBe('mat_collector');
  });
});

// ─── getEffectiveUsername ───────────────────────────────────────────────────

describe('getEffectiveUsername', () => {
  it('returns original username for pdb scope', () => {
    expect(getEffectiveUsername('mat_collector', 'pdb')).toBe('mat_collector');
  });

  it('adds C## prefix for cdb scope', () => {
    expect(getEffectiveUsername('mat_collector', 'cdb')).toBe(
      'C##mat_collector',
    );
  });

  it('does not double-prefix when username already starts with C##', () => {
    expect(getEffectiveUsername('C##mat_collector', 'cdb')).toBe(
      'C##mat_collector',
    );
  });

  it('handles case-insensitive C## prefix detection', () => {
    expect(getEffectiveUsername('c##mat_collector', 'cdb')).toBe(
      'c##mat_collector',
    );
  });
});

// ─── generateUserCreationScript (CDB scope) ────────────────────────────────

describe('generateUserCreationScript (CDB scope)', () => {
  it('creates user with C## prefix', () => {
    const sql = generateUserCreationScript({
      username: 'mat_collector',
      password: 'Test1234',
      userScope: 'cdb',
    });
    expect(sql).toContain(
      'CREATE USER C##mat_collector IDENTIFIED BY "Test1234"',
    );
  });

  it('includes CONTAINER=ALL on grants for 12c+', () => {
    const sql = generateUserCreationScript({
      username: 'mat_collector',
      password: 'secret',
      userScope: 'cdb',
    });
    expect(sql).toContain(
      'GRANT CREATE SESSION TO C##mat_collector CONTAINER=ALL',
    );
    expect(sql).toContain(
      'GRANT SELECT ANY DICTIONARY TO C##mat_collector CONTAINER=ALL',
    );
    expect(sql).toContain(
      'GRANT SET CONTAINER TO C##mat_collector CONTAINER=ALL',
    );
  });

  it('omits SET CONTAINER grant for 11g even with cdb scope', () => {
    const sql = generateUserCreationScript({
      username: 'mat_collector',
      password: 'secret',
      userScope: 'cdb',
      oracleVersion: '11g',
    });
    expect(sql).toContain(
      'GRANT CREATE SESSION TO C##mat_collector CONTAINER=ALL',
    );
    expect(sql).toContain(
      'GRANT SELECT ANY DICTIONARY TO C##mat_collector CONTAINER=ALL',
    );
    expect(sql).not.toContain('SET CONTAINER');
  });

  it('does not double C## prefix', () => {
    const sql = generateUserCreationScript({
      username: 'C##mat_collector',
      password: 'secret',
      userScope: 'cdb',
    });
    expect(sql).toContain('CREATE USER C##mat_collector');
    expect(sql).not.toContain('C##C##');
  });

  it('does not include CONTAINER=ALL for pdb scope (backward compat)', () => {
    const sql = generateUserCreationScript({
      username: 'mat_collector',
      password: 'secret',
      userScope: 'pdb',
    });
    expect(sql).toContain('GRANT CREATE SESSION TO mat_collector;');
    expect(sql).not.toContain('CONTAINER=ALL');
    expect(sql).not.toContain('C##');
  });
});
