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
import { iacContext } from './generate-iac.test-support.js';

function record(overrides: Partial<IInventoryRecord> = {}): IInventoryRecord {
  return {
    dbIdentifier: 'FINDB',
    assessmentStatus: 'success',
    targetAWSRegion: 'us-east-1',
    ...overrides,
  } as unknown as IInventoryRecord;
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
        migrationDatabases: ['Sales'],
      }),
    );

    expect(ctx.sourceEngine).toBe('sqlserver');
    expect(ctx.engineLabel).toBe('SQL Server');
    expect(ctx.dbPort).toBe(1433);
    expect(ctx.customEngine).toBe('custom-sqlserver-se');
    expect(ctx.cdkEngine).toBe(
      'rds.DatabaseInstanceEngine.sqlServerSe({ version: rds.SqlServerEngineVersion.VER_15 })',
    );
    expect(ctx.dms?.engineName).toBe('sqlserver');
    expect(ctx.dmsRunBy).toBe('customer');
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
    // This used to assert `customEngine === 'custom-sqlserver-ee'`, which
    // blessed the same billing substitution the Web case above fixes:
    // `engine-profiles.customEngine` only returns `-se` or `-ee`, so a
    // free-licence Developer recommendation generated an **Enterprise** engine.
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

  it('uses the SQL Server Enterprise custom engine for an enterprise record', () => {
    const ctx = iacContext(
      record({ sourceEngine: 'sqlserver', recEdition: 'enterprise-edition' }),
    );
    expect(ctx.customEngine).toBe('custom-sqlserver-ee');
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
    expect(ctx.customEngine).toBe('custom-oracle-ee');
    expect(ctx.cdkEngine).toBe(
      'rds.DatabaseInstanceEngine.oracleEe({ version: rds.OracleEngineVersion.VER_19 })',
    );
    expect(ctx.needsGoldenGate).toBe(true);
  });

  it('throws for a missing source engine rather than assuming Oracle', () => {
    expect(() => iacContext(record())).toThrow(/unknown source engine/i);
  });

  const dmsContext = (migrationDatabases: string[]) =>
    iacContext(
      record({
        sourceEngine: 'sqlserver',
        recMigrationStrategy: 'native-backup-restore-dms',
        migrationDatabases,
      }),
    );

  it("keeps each database's DMS endpoint IDs, unique to its name, wherever it is listed", () => {
    const idsOf = (migrationDatabases: string[]) =>
      Object.fromEntries(
        (
          dmsContext(migrationDatabases).customerDms?.endpointDatabases ?? []
        ).map(({ databaseName, logicalIdSuffix }) => [
          databaseName,
          logicalIdSuffix,
        ]),
      );
    const ids = idsOf(['A-B', 'AB', 'A-B']);

    expect(ids).toEqual(idsOf(['AB', 'A-B']));
    expect(ids['A-B']).not.toBe(ids.AB);
  });

  it.each([
    ['no', [], /No Migration Databases are listed for FINDB/],
    [
      '100',
      Array.from({ length: 100 }, (_, i) => `db${i}`),
      /FINDB lists 100 Migration Databases, .* at most 99/,
    ],
  ])(
    'refuses a SQL Server server migrated with DMS with %s databases',
    (_, migrationDatabases, refusal) => {
      expect(() => dmsContext(migrationDatabases)).toThrow(refusal);
    },
  );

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

    it('defaults a platform-only RDS Custom target per engine', () => {
      // RDS Custom for Oracle is BYOL-only; for SQL Server, License Included
      // exists. Neither reaches the license check (the Custom stack takes no
      // license model), but the context value should still be engine-correct.
      expect(
        buildOracle({ recTargetPlatform: 'rds-custom' }).licenseModel,
      ).toBe('rds.LicenseModel.BRING_YOUR_OWN_LICENSE');
      expect(build({ recTargetPlatform: 'rds-custom' }).licenseModel).toBe(
        'rds.LicenseModel.LICENSE_INCLUDED',
      );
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

  it('leaves RDS Custom alone — its stack takes no license model', () => {
    expect(() =>
      build({ recTargetPlatform: 'rds-custom', recLicenseModel: 'byol' }),
    ).not.toThrow();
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
