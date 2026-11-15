/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mocks ──────────────────────────────────────────────────────────────────

const mockRunSqlInline = vi.fn();

vi.mock('./sqlcmd-executor.js', () => ({
  runSqlInline: (...args: unknown[]) => mockRunSqlInline(...args),
  // Pure helpers — use the real escaping behaviour in these tests.
  quoteSqlIdentifier: (name: string) => `[${name.replace(/\]/g, ']]')}]`,
  escapeSqlLiteral: (value: string) => value.replace(/'/g, "''"),
}));

// ─── Import module under test ───────────────────────────────────────────────

let generateUserCreationScript: (typeof import('./user-provisioner.js'))['generateUserCreationScript'];
let provisionUser: (typeof import('./user-provisioner.js'))['provisionUser'];

function makeProvisionInput(overrides: Record<string, unknown> = {}) {
  return {
    adminUsername: 'sa',
    adminPassword: 'admin-pass',
    host: 'db.example.com',
    port: 1433,
    instanceName: undefined,
    encrypt: true,
    trustServerCertificate: true,
    newUsername: 'mat_collector',
    newPassword: 'collector-pass',
    ...overrides,
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();

  const mod = await import('./user-provisioner.js');
  generateUserCreationScript = mod.generateUserCreationScript;
  provisionUser = mod.provisionUser;
});

// ─── generateUserCreationScript ───────────────────────────────────────────────

describe('generateUserCreationScript', () => {
  it('creates a login and grants the collector permissions', () => {
    const script = generateUserCreationScript({
      username: 'mat_collector',
      password: 'p@ss',
    });

    expect(script).toContain(
      "CREATE LOGIN [mat_collector] WITH PASSWORD = N'p@ss';",
    );
    expect(script).toContain('GRANT VIEW SERVER STATE TO [mat_collector];');
    expect(script).toContain('GRANT VIEW ANY DEFINITION TO [mat_collector];');
    expect(script).toContain('GRANT VIEW ANY DATABASE TO [mat_collector];');
    expect(script).toContain('GO');
  });

  it('escapes single quotes in the password literal', () => {
    const script = generateUserCreationScript({
      username: 'mat_collector',
      password: "a'b",
    });
    expect(script).toContain("WITH PASSWORD = N'a''b';");
  });

  it('escapes closing brackets in the username identifier (SQL injection)', () => {
    const script = generateUserCreationScript({
      username: 'evil]; DROP LOGIN [sa]--',
      password: 'p',
    });
    // `]` is doubled, so the injected `];` stays inside the identifier.
    expect(script).toContain(
      'CREATE LOGIN [evil]]; DROP LOGIN [sa]]--] WITH PASSWORD',
    );
    // The raw (unescaped) break-out form must NOT appear anywhere.
    expect(script).not.toContain('[evil]; DROP LOGIN [sa]--]');
    expect(script).toContain(
      'GRANT VIEW SERVER STATE TO [evil]]; DROP LOGIN [sa]]--];',
    );
  });
});

// ─── provisionUser ────────────────────────────────────────────────────────────

describe('provisionUser', () => {
  it('returns success when no errors are reported', async () => {
    mockRunSqlInline.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    const result = await provisionUser(makeProvisionInput());
    expect(result.success).toBe(true);
    expect(result.username).toBe('mat_collector');
    expect(result.errors).toEqual([]);
  });

  it('enriches an invalid-admin-credentials error (Msg 18456)', async () => {
    mockRunSqlInline.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 1,
      errors: [{ code: 'Msg 18456', message: 'Login failed' }],
    });

    const result = await provisionUser(makeProvisionInput());
    expect(result.success).toBe(false);
    expect(result.errors[0].message).toContain(
      'Invalid administrator credentials',
    );
  });

  it('enriches an already-exists error (Msg 15025)', async () => {
    mockRunSqlInline.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 1,
      errors: [{ code: 'Msg 15025', message: 'already exists' }],
    });

    const result = await provisionUser(makeProvisionInput());
    expect(result.success).toBe(false);
    expect(result.errors[0].message).toContain('already exists');
  });

  it('deduplicates repeated identical errors', async () => {
    mockRunSqlInline.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 1,
      errors: [
        { code: 'Msg 15118', message: 'password policy' },
        { code: 'Msg 15118', message: 'password policy' },
      ],
    });

    const result = await provisionUser(makeProvisionInput());
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].message).toContain('password policy');
  });
});
