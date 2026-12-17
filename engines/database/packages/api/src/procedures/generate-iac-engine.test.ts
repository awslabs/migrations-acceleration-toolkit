/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Engine-awareness of IaC generation: buildIacGenerationContext must derive the
 * CDK engine, custom-engine string, port, and migration capabilities from the
 * record's sourceEngine, and refuse an unknown engine rather than silently
 * emitting an Oracle stack.
 */
import { describe, it, expect } from 'vitest';

import type { IInventoryRecord } from '../schema/inventory.js';
import { ENGINE_PROFILES } from './engine-profiles.js';
import { iacContext } from './generate-iac.test-support.js';
import { NATIVE_BACKUP_NEEDS_RDS } from './sqlserver-execution-settings-rules.js';

function record(overrides: Partial<IInventoryRecord> = {}): IInventoryRecord {
  return {
    dbIdentifier: 'FINDB',
    assessmentStatus: 'success',
    targetAWSRegion: 'us-east-1',
    ...overrides,
  } as unknown as IInventoryRecord;
}

function rdsCustomRecord(
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return record({
    sourceEngine: 'sqlserver',
    recTargetPlatform: 'rds-custom',
    recMigrationStrategy: 'db-mirroring',
    ...overrides,
  });
}

describe('buildIacGenerationContext engine awareness', () => {
  it('builds a SQL Server RDS Custom context for a sqlserver record', () => {
    const ctx = iacContext(
      record({
        sourceEngine: 'sqlserver',
        recTargetPlatform: 'rds-custom',
        recEdition: 'standard-edition',
        recTargetVersion: 15,
        recMigrationStrategy: 'native-backup-restore-dms',
      }),
    );

    expect(ctx.sourceEngine).toBe('sqlserver');
    expect(ctx.engineLabel).toBe('SQL Server');
    expect(ctx.dbPort).toBe(1433);
    expect(ctx.cdkEngine).toBe(
      'rds.DatabaseInstanceEngine.sqlServerSe({ version: rds.SqlServerEngineVersion.VER_15 })',
    );
    expect(ctx.needsGoldenGate).toBe(false);
    expect(ctx.needsStagingEc2).toBe(false);
  });

  it('maps a Web-edition recommendation to the Web engine', () => {
    // `standard-edition ? se : ee` sent Web to Enterprise, so a Web
    // recommendation deployed — and was billed as — an Enterprise instance.
    const ctx = iacContext(
      record({
        sourceEngine: 'sqlserver',
        recTargetPlatform: 'rds',
        recEdition: 'web-edition',
        recTargetVersion: 15,
      }),
    );
    expect(ctx.cdkEngine).toBe(
      'rds.DatabaseInstanceEngine.sqlServerWeb({ version: rds.SqlServerEngineVersion.VER_15 })',
    );
  });

  it('refuses a Developer-edition recommendation on RDS Custom too', () => {
    // Building Developer as `custom-sqlserver-ee` would deploy, and bill, an
    // **Enterprise** engine for a free-licence Developer recommendation.
    // `getDeveloperEditionInstanceClasses` borrows `custom-sqlserver-*` as a
    // sizing proxy, which is fine for choosing an instance class and not fine
    // for naming the engine a stack deploys.
    expect(() =>
      iacContext(
        record({
          sourceEngine: 'sqlserver',
          recTargetPlatform: 'rds-custom',
          recEdition: 'developer-edition',
          recTargetVersion: 15,
        }),
      ),
    ).toThrowError(/Developer Edition has no deployable RDS Custom engine/);
  });

  it('still generates a Developer-edition recommendation for EC2', () => {
    // EC2 is the one managed-nothing target: the customer installs the
    // database, the stack names no engine, so Developer is ordinary there and
    // must not be caught by the refusal above.
    const ctx = iacContext(
      record({
        sourceEngine: 'sqlserver',
        recTargetPlatform: 'ec2',
        recEdition: 'developer-edition',
        recTargetVersion: 15,
      }),
    );
    expect(ctx.target).toBe('ec2');
  });

  it.each([
    ['standard-edition', 'custom-sqlserver-se'],
    ['enterprise-edition', 'custom-sqlserver-ee'],
    ['web-edition', 'custom-sqlserver-web'],
  ])('builds %s on RDS Custom from %s', (recEdition, engine) => {
    const ctx = iacContext(
      rdsCustomRecord({ recEdition, recTargetVersion: 16 }),
    );
    expect(ctx.rdsCustom).toMatchObject({
      engine,
      majorEngineVersion: '16.00',
    });
  });

  it.each([
    [true, 1120],
    [false, undefined],
  ])(
    'with Multi-AZ %s, adds the SQS endpoint and the port between its hosts only for Multi-AZ',
    (recRequireMultiAZ, multiAzPort) => {
      const { rdsCustom } = iacContext(rdsCustomRecord({ recRequireMultiAZ }));
      expect(rdsCustom?.multiAzPort).toBe(multiAzPort);
      expect(rdsCustom?.vpcEndpoints.interfaceServices.includes('SQS')).toBe(
        recRequireMultiAZ,
      );
    },
  );

  it.each([
    [
      'Oracle',
      record({ sourceEngine: 'oracle', recTargetPlatform: 'rds-custom' }),
      ENGINE_PROFILES.oracle.rdsCustom.refusal,
    ],
    [
      'SQL Server Bring Your Own Media',
      rdsCustomRecord({ recLicenseModel: 'byom' }),
      'License Included only',
    ],
    [
      'SQL Server Bring Your Own Media, assessed before the license split',
      rdsCustomRecord({ recTargetPlatform: 'rds-byom' }),
      'License Included only',
    ],
    [
      'SQL Server native backup and restore',
      rdsCustomRecord({ recMigrationStrategy: 'native-backup-restore' }),
      NATIVE_BACKUP_NEEDS_RDS,
    ],
  ] as const)('refuses %s on RDS Custom', (_target, targetRecord, refusal) => {
    expect(() => iacContext(targetRecord)).toThrow(refusal);
  });

  it('defaults an unset SQL Server version and strategy from the profile', () => {
    const ctx = iacContext(record({ sourceEngine: 'sqlserver' }));
    expect(ctx.targetVersion).toBe(15);
    expect(ctx.migrationStrategy).toBe('native-backup-restore');
  });

  it('builds an Oracle context for an oracle record', () => {
    const ctx = iacContext(
      record({
        sourceEngine: 'oracle',
        recEdition: 'enterprise-edition',
        recTargetVersion: 19,
        recMigrationStrategy: 'oracle-data-pump-and-golden-gate',
      }),
    );
    expect(ctx.dbPort).toBe(1521);
    expect(ctx.cdkEngine).toBe(
      'rds.DatabaseInstanceEngine.oracleEe({ version: rds.OracleEngineVersion.VER_19 })',
    );
    expect(ctx.needsGoldenGate).toBe(true);
  });

  it('throws for a missing source engine rather than assuming Oracle', () => {
    expect(() => iacContext(record())).toThrow(/unknown source engine/i);
  });

  it('throws for an unknown source engine', () => {
    expect(() =>
      iacContext(record({ sourceEngine: 'postgres' as unknown as 'oracle' })),
    ).toThrow(/unknown source engine/i);
  });
});

describe('buildIacGenerationContext license model', () => {
  const base = {
    sourceEngine: 'sqlserver' as const,
    recEdition: 'standard-edition',
    recTargetVersion: 15,
    recMigrationStrategy: 'native-backup-restore',
  };

  function build(overrides: Partial<IInventoryRecord>) {
    return iacContext(record({ ...base, ...overrides }));
  }

  function buildOracle(overrides: Partial<IInventoryRecord>) {
    return iacContext(
      record({
        sourceEngine: 'oracle',
        recEdition: 'enterprise-edition',
        recTargetVersion: 19,
        recMigrationStrategy: 'oracle-data-pump',
        ...overrides,
      }),
    );
  }

  it('renders each license model as a CDK expression', () => {
    expect(
      build({ recTargetPlatform: 'rds', recLicenseModel: 'li' }).licenseModel,
    ).toBe('rds.LicenseModel.LICENSE_INCLUDED');
    expect(
      buildOracle({ recTargetPlatform: 'rds', recLicenseModel: 'byol' })
        .licenseModel,
    ).toBe('rds.LicenseModel.BRING_YOUR_OWN_LICENSE');
    // BYOM has no `rds.LicenseModel` member, so it is emitted as a cast.
    expect(
      build({ recTargetPlatform: 'rds', recLicenseModel: 'byom' }).licenseModel,
    ).toBe("'bring-your-own-media' as rds.LicenseModel");
  });

  it('rejects a license model the engine does not offer on RDS', () => {
    // Individually valid, but invalid for the engine — `isRdsLicenseModel`
    // cannot see that, and emitting it synthesises a stack CloudFormation then
    // rejects.
    expect(() =>
      build({ recTargetPlatform: 'rds', recLicenseModel: 'byol' }),
    ).toThrowError(/RDS for SQL Server does not offer BYOL/);
    expect(() =>
      buildOracle({ recTargetPlatform: 'rds', recLicenseModel: 'byom' }),
    ).toThrowError(/RDS for Oracle does not offer BYOM/);
  });

  it('rejects the legacy rds-byol platform for a SQL Server record', () => {
    // Legacy combined values normalize to a license model too, so the engine
    // check has to cover them.
    expect(() => build({ recTargetPlatform: 'rds-byol' })).toThrowError(
      /RDS for SQL Server does not offer BYOL/,
    );
  });

  it('defaults an unassessed record per engine rather than to BYOL', () => {
    // No recommendation at all: RDS for SQL Server has no BYOL, so the old
    // one-size default generated a stack that failed in CloudFormation.
    expect(build({ recTargetPlatform: undefined }).licenseModel).toBe(
      'rds.LicenseModel.LICENSE_INCLUDED',
    );
    expect(buildOracle({ recTargetPlatform: undefined }).licenseModel).toBe(
      'rds.LicenseModel.BRING_YOUR_OWN_LICENSE',
    );
  });

  describe('engine x platform x license model x edition', () => {
    it('rejects Oracle License Included on an Enterprise Edition target', () => {
      // Oracle License Included is a Standard Edition 2 offering, and the stack's
      // engine comes from `edition` — so Enterprise + LI emits an `oracleEe`
      // engine with LICENSE_INCLUDED, which CloudFormation rejects. The
      // engine/license check alone could not see this.
      expect(() =>
        buildOracle({
          recTargetPlatform: 'rds',
          recLicenseModel: 'li',
          recEdition: 'enterprise-edition',
        }),
      ).toThrowError(
        /Oracle offers License Included on Standard Edition 2 only/,
      );
    });

    it('allows Oracle License Included on a Standard Edition target', () => {
      expect(
        buildOracle({
          recTargetPlatform: 'rds',
          recLicenseModel: 'li',
          recEdition: 'standard-edition',
        }).licenseModel,
      ).toBe('rds.LicenseModel.LICENSE_INCLUDED');
    });

    it('rejects SQL Server BYOM on an edition RDS does not offer it for', () => {
      // The mirror of the Oracle edition rule: AWS publishes SQL Server BYOM
      // SKUs for Enterprise, Standard and Developer, which the assessment
      // already encodes (`byomPricingEdition` plus the Developer branch of
      // `assessByomEligibility`). An overridden Web-edition recommendation
      // would otherwise emit a BYOM stack AWS does not sell.
      expect(() =>
        build({
          recTargetPlatform: 'rds',
          recLicenseModel: 'byom',
          recEdition: 'web-edition',
        }),
      ).toThrowError(
        /Bring Your Own Media on Enterprise, Standard and Develop/,
      );
    });

    it.each(['enterprise-edition', 'standard-edition'])(
      'allows SQL Server BYOM on %s',
      (recEdition) => {
        expect(
          build({
            recTargetPlatform: 'rds',
            recLicenseModel: 'byom',
            recEdition,
          }).licenseModel,
        ).toBe("'bring-your-own-media' as rds.LicenseModel");
      },
    );

    it('refuses a Developer target on regular RDS, and says why', () => {
      // A non-prod SQL Server source is routinely recommended Developer
      // Edition + BYOM, and the engine mapping used to send it to
      // `sqlServerEe` — deploying a paid Enterprise database for a
      // free-licence recommendation. The licence model is not the problem
      // (AWS publishes the Developer engines as own-media), so the refusal
      // names the real blocker: those engines have no CDK L2 factory.
      expect(() =>
        build({
          recTargetPlatform: 'rds',
          recLicenseModel: 'byom',
          recEdition: 'developer-edition',
        }),
      ).toThrowError(/Developer Edition has no deployable Amazon RDS engine/);
    });

    it('defaults a platform-only Oracle target to BYOL, not License Included', () => {
      // `normalizeTargetPlatform('rds')` reports `li` as an engine-agnostic
      // default. Taking it literally gave Oracle the unsupported EE + LI pair
      // (and `edition` defaults to Enterprise), so the fallback is engine-aware.
      expect(
        buildOracle({ recTargetPlatform: 'rds', recLicenseModel: undefined })
          .licenseModel,
      ).toBe('rds.LicenseModel.BRING_YOUR_OWN_LICENSE');
      expect(
        buildOracle({ recTargetPlatform: 'rds', recLicenseModel: '' })
          .licenseModel,
      ).toBe('rds.LicenseModel.BRING_YOUR_OWN_LICENSE');
    });

    it('defaults a platform-only SQL Server target to License Included', () => {
      // The mirror case: SQL Server has no BYOL at all.
      expect(
        build({ recTargetPlatform: 'rds', recLicenseModel: undefined })
          .licenseModel,
      ).toBe('rds.LicenseModel.LICENSE_INCLUDED');
    });

    it('honours the license model a legacy combined value states', () => {
      // `rds-li` / `rds-byol` state their license model, so they are taken as
      // read rather than replaced by the engine default — subject to the same
      // edition rule.
      expect(
        buildOracle({
          recTargetPlatform: 'rds-li',
          recEdition: 'standard-edition',
        }).licenseModel,
      ).toBe('rds.LicenseModel.LICENSE_INCLUDED');
      expect(buildOracle({ recTargetPlatform: 'rds-byol' }).licenseModel).toBe(
        'rds.LicenseModel.BRING_YOUR_OWN_LICENSE',
      );
      expect(() =>
        buildOracle({
          recTargetPlatform: 'rds-li',
          recEdition: 'enterprise-edition',
        }),
      ).toThrowError(/Standard Edition 2 only/);
    });

    it('defaults a platform-only SQL Server RDS Custom target to License Included', () => {
      expect(
        build({
          recTargetPlatform: 'rds-custom',
          recMigrationStrategy: 'db-mirroring',
        }).licenseModel,
      ).toBe('rds.LicenseModel.LICENSE_INCLUDED');
    });

    it('defaults an EC2 target to BYOL for both engines', () => {
      expect(build({ recTargetPlatform: 'ec2' }).licenseModel).toBe(
        'rds.LicenseModel.BRING_YOUR_OWN_LICENSE',
      );
      expect(buildOracle({ recTargetPlatform: 'ec2' }).licenseModel).toBe(
        'rds.LicenseModel.BRING_YOUR_OWN_LICENSE',
      );
    });
  });

  it('falls back to the platform license model when recLicenseModel is blank', () => {
    // A cleared edit leaves an empty string, which `??` would have let through
    // to the BYOL default — wrong for a SQL Server License Included record and,
    // on RDS, a license model SQL Server does not support at all.
    expect(
      build({ recTargetPlatform: 'rds-li', recLicenseModel: '' }).licenseModel,
    ).toBe('rds.LicenseModel.LICENSE_INCLUDED');
  });

  it('rejects an invalid license model for a SQL Server record', () => {
    for (const recLicenseModel of ['BYOM', 'li ', 'License Included']) {
      expect(() =>
        build({ recTargetPlatform: 'rds', recLicenseModel }),
      ).toThrowError(/Unrecognised recommended license model/);
    }
  });

  it('rejects an unrecognised license model instead of defaulting to BYOL', () => {
    for (const recLicenseModel of ['BYOM', 'li ', 'License Included']) {
      expect(() =>
        build({ recTargetPlatform: 'rds', recLicenseModel }),
      ).toThrowError(/Unrecognised recommended license model/);
    }
  });

  it('rejects an unrecognised target platform', () => {
    expect(() => build({ recTargetPlatform: 'aurora' })).toThrowError(
      /Unrecognised recommended target platform/,
    );
  });
});
