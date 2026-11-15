/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  OracleConnectionConfigSchema,
  CreateConnectionInputSchema,
  UpdateConnectionInputSchema,
  TestConnectionInputSchema,
  CredentialsSchema,
  GenerateUserScriptInputSchema,
  ProvisionUserInputSchema,
  ProvisionResultSchema,
  PdbInfoSchema,
  EnvironmentInfoSchema,
  PermissionEntrySchema,
  CheckPermissionsInputSchema,
  CheckPermissionsOutputSchema,
} from './oracle-collector.js';

// ─── Helpers ───────────────────────────────────────────────────────────────────

function makeValidConfig() {
  return {
    id: '550e8400-e29b-41d4-a716-446655440000',
    name: 'prod-oracle',
    host: 'db.example.com',
    port: 1521,
    connectType: 'SERVICE_NAME' as const,
    connectValue: 'ORCL',
    username: 'admin',
    oracleVersion: '12c+' as const,
    skipPdbDiscovery: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeValidCreateInput() {
  return {
    name: 'prod-oracle',
    host: 'db.example.com',
    connectType: 'SERVICE_NAME' as const,
    connectValue: 'ORCL',
    username: 'admin',
    password: 'secret123',
  };
}

// ─── OracleConnectionConfigSchema ──────────────────────────────────────────────

describe('OracleConnectionConfigSchema', () => {
  it('accepts a valid config', () => {
    const result = OracleConnectionConfigSchema.parse(makeValidConfig());
    expect(result.id).toBe('550e8400-e29b-41d4-a716-446655440000');
    expect(result.port).toBe(1521);
  });

  it('accepts optional test status fields', () => {
    const config = {
      ...makeValidConfig(),
      lastTestStatus: 'success' as const,
      lastTestAt: '2026-01-02T00:00:00.000Z',
    };
    const result = OracleConnectionConfigSchema.parse(config);
    expect(result.lastTestStatus).toBe('success');
    expect(result.lastTestAt).toBe('2026-01-02T00:00:00.000Z');
  });

  it('rejects invalid UUID for id', () => {
    expect(() =>
      OracleConnectionConfigSchema.parse({
        ...makeValidConfig(),
        id: 'not-a-uuid',
      }),
    ).toThrow();
  });

  it('rejects empty name', () => {
    expect(() =>
      OracleConnectionConfigSchema.parse({ ...makeValidConfig(), name: '' }),
    ).toThrow();
  });

  it('rejects port out of range', () => {
    expect(() =>
      OracleConnectionConfigSchema.parse({ ...makeValidConfig(), port: 0 }),
    ).toThrow();
    expect(() =>
      OracleConnectionConfigSchema.parse({ ...makeValidConfig(), port: 70000 }),
    ).toThrow();
  });

  it('rejects invalid connectType', () => {
    expect(() =>
      OracleConnectionConfigSchema.parse({
        ...makeValidConfig(),
        connectType: 'TNS',
      }),
    ).toThrow();
  });

  it('rejects invalid oracleVersion', () => {
    expect(() =>
      OracleConnectionConfigSchema.parse({
        ...makeValidConfig(),
        oracleVersion: '10g',
      }),
    ).toThrow();
  });
});

// ─── CreateConnectionInputSchema ───────────────────────────────────────────────

describe('CreateConnectionInputSchema', () => {
  it('accepts valid input and applies defaults', () => {
    const result = CreateConnectionInputSchema.parse(makeValidCreateInput());
    expect(result.port).toBe(1521);
    expect(result.oracleVersion).toBe('12c+');
    expect(result.skipPdbDiscovery).toBe(false);
  });

  it('allows overriding defaults', () => {
    const input = {
      ...makeValidCreateInput(),
      port: 1522,
      oracleVersion: '11g' as const,
      skipPdbDiscovery: true,
    };
    const result = CreateConnectionInputSchema.parse(input);
    expect(result.port).toBe(1522);
    expect(result.oracleVersion).toBe('11g');
    expect(result.skipPdbDiscovery).toBe(true);
  });

  it('rejects empty password', () => {
    expect(() =>
      CreateConnectionInputSchema.parse({
        ...makeValidCreateInput(),
        password: '',
      }),
    ).toThrow();
  });

  it('rejects missing required fields', () => {
    expect(() => CreateConnectionInputSchema.parse({})).toThrow();
  });
});

// ─── UpdateConnectionInputSchema ───────────────────────────────────────────────

describe('UpdateConnectionInputSchema', () => {
  it('accepts id-only input', () => {
    const result = UpdateConnectionInputSchema.parse({
      id: '550e8400-e29b-41d4-a716-446655440000',
    });
    expect(result.id).toBe('550e8400-e29b-41d4-a716-446655440000');
    expect(result.name).toBeUndefined();
  });

  it('accepts partial updates', () => {
    const result = UpdateConnectionInputSchema.parse({
      id: '550e8400-e29b-41d4-a716-446655440000',
      name: 'updated-name',
      port: 1522,
    });
    expect(result.name).toBe('updated-name');
    expect(result.port).toBe(1522);
    expect(result.host).toBeUndefined();
  });

  it('rejects missing id', () => {
    expect(() => UpdateConnectionInputSchema.parse({ name: 'test' })).toThrow();
  });
});

// ─── TestConnectionInputSchema ─────────────────────────────────────────────────

describe('TestConnectionInputSchema', () => {
  it('accepts valid UUID', () => {
    const result = TestConnectionInputSchema.parse({
      id: '550e8400-e29b-41d4-a716-446655440000',
    });
    expect(result.id).toBe('550e8400-e29b-41d4-a716-446655440000');
  });

  it('rejects non-UUID', () => {
    expect(() => TestConnectionInputSchema.parse({ id: 'abc' })).toThrow();
  });
});

// ─── CredentialsSchema ─────────────────────────────────────────────────────────

describe('CredentialsSchema', () => {
  it('accepts valid credentials', () => {
    const result = CredentialsSchema.parse({
      username: 'admin',
      password: 'secret',
    });
    expect(result.username).toBe('admin');
  });

  it('rejects empty username', () => {
    expect(() =>
      CredentialsSchema.parse({ username: '', password: 'secret' }),
    ).toThrow();
  });

  it('rejects empty password', () => {
    expect(() =>
      CredentialsSchema.parse({ username: 'admin', password: '' }),
    ).toThrow();
  });
});

// ─── GenerateUserScriptInputSchema ──────────────────────────────────────────

describe('GenerateUserScriptInputSchema', () => {
  it('applies default username', () => {
    const result = GenerateUserScriptInputSchema.parse({ password: 'secret' });
    expect(result.username).toBe('mat_collector');
    expect(result.password).toBe('secret');
  });

  it('allows overriding username', () => {
    const result = GenerateUserScriptInputSchema.parse({
      username: 'custom_user',
      password: 'secret',
    });
    expect(result.username).toBe('custom_user');
  });

  it('rejects empty password', () => {
    expect(() =>
      GenerateUserScriptInputSchema.parse({ password: '' }),
    ).toThrow();
  });

  it('rejects missing password', () => {
    expect(() => GenerateUserScriptInputSchema.parse({})).toThrow();
  });
});

// ─── ProvisionUserInputSchema ───────────────────────────────────────────────

describe('ProvisionUserInputSchema', () => {
  function makeValidProvisionInput() {
    return {
      dbaUsername: 'sys',
      dbaPassword: 'dba_secret',
      host: 'db.example.com',
      connectType: 'SERVICE_NAME' as const,
      connectValue: 'ORCL',
      newPassword: 'new_secret',
    };
  }

  it('accepts valid input and applies defaults', () => {
    const result = ProvisionUserInputSchema.parse(makeValidProvisionInput());
    expect(result.port).toBe(1521);
    expect(result.newUsername).toBe('mat_collector');
  });

  it('allows overriding defaults', () => {
    const result = ProvisionUserInputSchema.parse({
      ...makeValidProvisionInput(),
      port: 1522,
      newUsername: 'custom_user',
    });
    expect(result.port).toBe(1522);
    expect(result.newUsername).toBe('custom_user');
  });

  it('rejects empty dbaUsername', () => {
    expect(() =>
      ProvisionUserInputSchema.parse({
        ...makeValidProvisionInput(),
        dbaUsername: '',
      }),
    ).toThrow();
  });

  it('rejects port out of range', () => {
    expect(() =>
      ProvisionUserInputSchema.parse({
        ...makeValidProvisionInput(),
        port: 0,
      }),
    ).toThrow();
  });
});

// ─── ProvisionResultSchema ──────────────────────────────────────────────────

describe('ProvisionResultSchema', () => {
  it('accepts a successful result', () => {
    const result = ProvisionResultSchema.parse({
      success: true,
      username: 'mat_collector',
      errors: [],
    });
    expect(result.success).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('accepts a result with errors', () => {
    const result = ProvisionResultSchema.parse({
      success: false,
      username: 'mat_collector',
      errors: [{ code: 'ORA-01920', message: 'user name conflicts' }],
    });
    expect(result.errors).toHaveLength(1);
  });

  it('accepts errors with optional statement', () => {
    const result = ProvisionResultSchema.parse({
      success: false,
      username: 'mat_collector',
      errors: [
        {
          code: 'ORA-01920',
          message: 'user name conflicts',
          statement: 'CREATE USER mat_collector',
        },
      ],
    });
    expect(result.errors[0].statement).toBe('CREATE USER mat_collector');
  });
});

// ─── PdbInfoSchema ──────────────────────────────────────────────────────────

describe('PdbInfoSchema', () => {
  it('accepts valid PDB info', () => {
    const result = PdbInfoSchema.parse({
      name: 'PDB1',
      conId: 3,
      openMode: 'READ WRITE',
    });
    expect(result.name).toBe('PDB1');
    expect(result.conId).toBe(3);
  });

  it('rejects non-integer conId', () => {
    expect(() =>
      PdbInfoSchema.parse({ name: 'PDB1', conId: 3.5, openMode: 'READ WRITE' }),
    ).toThrow();
  });
});

// ─── EnvironmentInfoSchema ──────────────────────────────────────────────────

describe('EnvironmentInfoSchema', () => {
  function makeValidEnvInfo() {
    return {
      version: '19.3.0.0.0',
      instanceName: 'ORCL',
      hostName: 'db-host',
      databaseName: 'ORCL',
      isCdb: true,
      isRac: false,
      nodeCount: 1,
      hasAwr: true,
      awrRetentionDays: 8,
      pdbs: [{ name: 'PDB1', conId: 3, openMode: 'READ WRITE' }],
    };
  }

  it('accepts valid environment info', () => {
    const result = EnvironmentInfoSchema.parse(makeValidEnvInfo());
    expect(result.version).toBe('19.3.0.0.0');
    expect(result.pdbs).toHaveLength(1);
  });

  it('accepts null awrRetentionDays', () => {
    const result = EnvironmentInfoSchema.parse({
      ...makeValidEnvInfo(),
      awrRetentionDays: null,
    });
    expect(result.awrRetentionDays).toBeNull();
  });

  it('accepts empty pdbs array', () => {
    const result = EnvironmentInfoSchema.parse({
      ...makeValidEnvInfo(),
      isCdb: false,
      pdbs: [],
    });
    expect(result.pdbs).toEqual([]);
  });

  it('rejects nodeCount less than 1', () => {
    expect(() =>
      EnvironmentInfoSchema.parse({ ...makeValidEnvInfo(), nodeCount: 0 }),
    ).toThrow();
  });

  it('rejects negative awrRetentionDays', () => {
    expect(() =>
      EnvironmentInfoSchema.parse({
        ...makeValidEnvInfo(),
        awrRetentionDays: -1,
      }),
    ).toThrow();
  });
});

// ─── PermissionEntrySchema ──────────────────────────────────────────────────

describe('PermissionEntrySchema', () => {
  it('accepts valid entry', () => {
    const result = PermissionEntrySchema.parse({
      view: 'V$INSTANCE',
      purpose: 'Instance information',
      required: true,
      granted: true,
    });
    expect(result.view).toBe('V$INSTANCE');
  });

  it('rejects missing fields', () => {
    expect(() => PermissionEntrySchema.parse({ view: 'V$INSTANCE' })).toThrow();
  });
});

// ─── CheckPermissionsInputSchema ────────────────────────────────────────────

describe('CheckPermissionsInputSchema', () => {
  it('accepts valid UUID', () => {
    const result = CheckPermissionsInputSchema.parse({
      connectionId: '550e8400-e29b-41d4-a716-446655440000',
    });
    expect(result.connectionId).toBe('550e8400-e29b-41d4-a716-446655440000');
  });

  it('rejects non-UUID', () => {
    expect(() =>
      CheckPermissionsInputSchema.parse({ connectionId: 'not-a-uuid' }),
    ).toThrow();
  });
});

// ─── CheckPermissionsOutputSchema ───────────────────────────────────────────

describe('CheckPermissionsOutputSchema', () => {
  it('accepts valid output', () => {
    const result = CheckPermissionsOutputSchema.parse({
      environment: {
        version: '19.3.0.0.0',
        instanceName: 'ORCL',
        hostName: 'db-host',
        databaseName: 'ORCL',
        isCdb: false,
        isRac: false,
        nodeCount: 1,
        hasAwr: true,
        awrRetentionDays: 8,
        pdbs: [],
      },
      permissions: [
        {
          view: 'V$INSTANCE',
          purpose: 'Instance information',
          required: true,
          granted: true,
        },
      ],
      allRequiredGranted: true,
      missingGrants: [],
    });
    expect(result.allRequiredGranted).toBe(true);
  });

  it('accepts output with missing grants', () => {
    const result = CheckPermissionsOutputSchema.parse({
      environment: {
        version: '11.2.0.4.0',
        instanceName: 'XE',
        hostName: 'db-host',
        databaseName: 'XE',
        isCdb: false,
        isRac: false,
        nodeCount: 1,
        hasAwr: false,
        awrRetentionDays: null,
        pdbs: [],
      },
      permissions: [
        {
          view: 'V$INSTANCE',
          purpose: 'Instance information',
          required: true,
          granted: false,
        },
      ],
      allRequiredGranted: false,
      missingGrants: ['GRANT SELECT ON SYS.V_$INSTANCE TO mat_collector;'],
    });
    expect(result.allRequiredGranted).toBe(false);
    expect(result.missingGrants).toHaveLength(1);
  });
});
