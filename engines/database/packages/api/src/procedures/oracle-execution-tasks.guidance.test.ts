/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { t } from '../init.js';
import {
  ua1DbaQuiesce,
  a1DataPumpExport,
  u2UploadDmp,
  a2ImportToRds,
  ab3StartDmsCdc,
} from './oracle-execution-tasks.js';

const caller = t.createCallerFactory(
  t.router({
    ua1Guidance: ua1DbaQuiesce.getGuidance,
    a1Guidance: a1DataPumpExport.getGuidance,
    u2Guidance: u2UploadDmp.getGuidance,
    a2Guidance: a2ImportToRds.getGuidance,
    ab3Guidance: ab3StartDmsCdc.getGuidance,
  }),
)({});

/**
 * The UA1 guidance is the only place in MAT that says how to create the
 * DataPump-export user, and A1's pre-flight check (assertExportUserReady)
 * points operators straight at it. So the statements that check has to enforce
 * and the statements this page hands out are one thing, asserted here: a
 * gate that fails for a privilege the instructions never mention is a dead end.
 *
 * The quota is the specific reason this test exists. Omitting it produces
 * `ORA-31626: job does not exist` from DBMS_DATAPUMP.OPEN and nothing else —
 * measured on Oracle 21c — which names neither the quota nor the
 * master table it could not create.
 */
describe('ua1DbaQuiesce guidance', () => {
  it('hands out everything the Export needs, quota included', async () => {
    const { markdown } = await caller.ua1Guidance({ token: 'any' });

    expect(markdown).toContain('QUOTA UNLIMITED ON');
    expect(markdown).toContain('GRANT CREATE TABLE TO mat_export');
    expect(markdown).toContain(
      'GRANT EXECUTE ON SYS.DBMS_CRYPTO TO mat_export',
    );
    expect(markdown).toContain(
      'GRANT DATAPUMP_EXP_FULL_DATABASE TO mat_export',
    );
    expect(markdown).toContain(
      'GRANT READ, WRITE ON DIRECTORY DATA_PUMP_DIR TO mat_export',
    );
  });

  /**
   * Handing out the right statements is not enough if the operator runs them
   * against the wrong database. A self-managed Source commonly hosts several
   * instances — the verification environment runs three (ORCLEE / ORCLSE2 /
   * ORCLCDB) — and every statement in step 3 reports `Grant succeeded` against
   * any of them. The Export then fails with the same bare ORA-31626 as if
   * nothing had been granted, and A1's pre-flight agrees the Source is ready,
   * because it inspects the database it connects to. So the page has to say
   * which database, and how to tell.
   */
  it('says which database to run the grants in', async () => {
    const { markdown } = await caller.ua1Guidance({ token: 'any' });

    expect(markdown).toContain("SYS_CONTEXT('USERENV', 'DB_NAME')");
    expect(markdown).toContain('ALTER SESSION SET CONTAINER');
    expect(markdown).toContain('ORACLE_SID');
  });

  it('names the error the missing quota actually produces', async () => {
    const { markdown } = await caller.ua1Guidance({ token: 'any' });

    expect(markdown).toContain('ORA-31626');
    expect(markdown).toContain('PLS-00201');
  });

  it('gates Proceed on the privileges, not merely on the user existing', async () => {
    const { markdown } = await caller.ua1Guidance({ token: 'any' });
    const gate = markdown.slice(
      markdown.indexOf('## Before you click Proceed'),
    );

    expect(gate).toContain('quota');
    expect(gate).toContain('DBMS_CRYPTO');
  });
});

/**
 * The Deploy Infrastructure page warns about this bucket grant too, and that is
 * the only place it can be fixed cheaply — but Assessment, IaC generation, wave
 * planning, UA1 and A1 all sit between there and here, so the warning alone is
 * the kind a reader meets weeks too early. U2 is where it actually fails, and
 * where failing costs the most: UA1 has already stopped the application, so an
 * AccessDenied on the upload extends a live outage. Measured — the
 * upload host's role came back `implicitDeny` from simulate-principal-policy
 * while the deploying principal held Admin, so satisfying "Before You Begin"
 * says nothing about whether this step will work.
 *
 * Both pages need it; this asserts the one that has the audience at the moment
 * it matters.
 */
describe('u2UploadDmp guidance', () => {
  it('says the upload host needs a grant the deployment does not give it', async () => {
    const { markdown } = await caller.u2Guidance({ token: 'any' });

    expect(markdown).toContain('s3:PutObject');
    // A dump is never small enough to arrive in a single part.
    expect(markdown).toContain('s3:AbortMultipartUpload');
    // The bucket is encrypted with a key of its own.
    expect(markdown).toContain('kms:GenerateDataKey');
    expect(markdown).toContain('kms:Decrypt');
    expect(markdown).toContain('The deployment does not grant it');
    expect(markdown).toContain('AccessDenied');
  });
});

describe('a1DataPumpExport guidance', () => {
  it('tells the reader that MAT checks the export user before exporting', async () => {
    const { markdown } = await caller.a1Guidance({ token: 'any' });

    expect(markdown).toContain('UNLIMITED TABLESPACE');
    expect(markdown).toContain('DBMS_CRYPTO');
    expect(markdown).toContain('ORA-31626');
  });
});

describe('a2ImportToRds guidance', () => {
  it('says where the download task id is and how to read its log without connecting', async () => {
    const { markdown } = await caller.a2Guidance({ token: 'any' });

    expect(markdown).toContain('s3DownloadTaskId');
    expect(markdown).toContain('--filename-contains dbtask');
    expect(markdown).toContain('download-db-log-file-portion');
    expect(markdown).toContain(
      "'DATA_PUMP_DIR', 'mat-import-<project>-<migration-id>.log'",
    );
  });

  it('says an empty dba_datapump_jobs after the job is normal', async () => {
    const { markdown } = await caller.a2Guidance({ token: 'any' });

    expect(markdown).toMatch(
      /dba_datapump_jobs` returns no rows once the job has finished/,
    );
  });

  it('says the .sha256 is deleted with the dump and the Import log is kept', async () => {
    const { markdown } = await caller.a2Guidance({ token: 'any' });

    expect(markdown).toMatch(/deletes the staged dump and its `\.sha256`/);
    expect(markdown).toMatch(/Import's log.*stays there/);
  });
});

describe('ab3StartDmsCdc guidance', () => {
  it('gives the CloudWatch dimensions and warns that the task name is not one', async () => {
    const { markdown } = await caller.ab3Guidance({ token: 'any' });

    expect(markdown).toContain('cloudWatchDimensions');
    expect(markdown).toContain('aws cloudwatch get-metric-statistics');
    expect(markdown).toContain(
      'Name=ReplicationInstanceIdentifier,Value=<ReplicationInstanceIdentifier>',
    );
    expect(markdown).toContain(
      'Name=ReplicationTaskIdentifier,Value=<ReplicationTaskIdentifier>',
    );
    expect(markdown).toMatch(
      /last part of the task ARN, not the `rt-replicationtask-…` name/,
    );
  });
});
