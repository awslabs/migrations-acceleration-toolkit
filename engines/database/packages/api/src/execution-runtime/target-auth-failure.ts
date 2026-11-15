/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { DescribeDBInstancesCommand, RDSClient } from '@aws-sdk/client-rds';
import type { AwsCredentialIdentityProvider } from '@smithy/types';
import { runSqlInline } from '../oracle-collector/sqlplus-executor.js';
import { awsClientConfig } from './aws-client-config.js';
import { formatSqlErrors } from '../utils/errors.js';
import { targetDbSecretName } from './target-db-secret.js';

/**
 * Oracle's answers to "the password in the secret is not the password on the
 * instance". ORA-01017 is the one this actually produces; the other two are
 * included because they are the same class of problem (the credential is no
 * longer usable) and produce the same dead end for an operator who has only the
 * code to go on.
 */
const AUTH_FAILURE_CODES = new Set(['ORA-01017', 'ORA-28000', 'ORA-28001']);

export function isTargetAuthFailure(
  errors: readonly { readonly code: string }[],
): boolean {
  return errors.some((e) => AUTH_FAILURE_CODES.has(e.code));
}

/**
 * The DB instance identifier from an RDS endpoint hostname.
 *
 * The RDS stack creates the instance without `instanceIdentifier`, so its
 * physical id is CloudFormation-generated and cannot be derived from
 * `projectName`. It is recoverable from the endpoint MAT already reads out of
 * the stack: RDS endpoints are always
 * `<db-instance-identifier>.<hash>.<region>.rds.amazonaws.com`.
 */
export function dbInstanceIdentifierFromEndpoint(
  endpointAddress: string | undefined,
): string | undefined {
  const first = endpointAddress?.split('.')[0]?.trim();
  return first ? first : undefined;
}

/**
 * Explain a Target authentication failure in terms of the split that causes it
 * (I-23), or return undefined when the cause is something else.
 *
 * The Target master password lives in two places that nothing keeps in sync:
 * the `<projectName>-target-db-credentials` secret (created by the RDS stack)
 * and the instance's own master password. The stack passes the former into the
 * latter at create time, so a fresh deployment is consistent — but the secret
 * is a plain stack-owned secret, not an RDS-managed one, so RDS neither rotates
 * it nor updates it when the master password changes. Measured:
 * `describe-db-instances --query 'DBInstances[0].MasterUserSecret'` returns
 * `None`.
 *
 * The result is a change that succeeds on one side and is never reported on the
 * other. `modify-db-instance --master-user-password` returns success; the secret
 * keeps the old value; `put-secret-value` returns success; the instance keeps
 * the old password. Neither command errors, and neither side is checkable
 * against the other — a password cannot be read back out of RDS. So the split
 * is only observable at the next connect, which is here: a bare ORA-01017 in a
 * DataPump step, arbitrarily far from the change that caused it.
 *
 * `MasterUserSecret` is read to say which of the two shapes this deployment has,
 * because the recovery differs. It is a best-effort diagnostic on a path that
 * has already failed: any error reading it is swallowed, and the caller keeps
 * the original Oracle error either way.
 */
export async function describeTargetAuthFailure(params: {
  projectName: string;
  endpointAddress: string | undefined;
  credentials: AwsCredentialIdentityProvider;
  region: string;
}): Promise<string> {
  const secretName = targetDbSecretName(params.projectName);
  const shared =
    `The username/password MAT used came from the secret ${secretName}, and the Target RDS instance rejected it. ` +
    `Nothing keeps that secret and the instance's master password in step: the RDS stack seeds the instance from ` +
    `the secret at create time only. After that, 'modify-db-instance --master-user-password' and ` +
    `'put-secret-value' each report success while changing just one side, so this error usually surfaces one or ` +
    `more phases after the change that caused it.`;

  const instanceId = dbInstanceIdentifierFromEndpoint(params.endpointAddress);
  if (!instanceId) return shared;

  let managedSecretArn: string | undefined;
  try {
    const client = new RDSClient(
      awsClientConfig(params.region, params.credentials),
    );
    const result = await client.send(
      new DescribeDBInstancesCommand({ DBInstanceIdentifier: instanceId }),
    );
    managedSecretArn =
      result.DBInstances?.[0]?.MasterUserSecret?.SecretArn ?? undefined;
  } catch {
    // Diagnostics must never displace the Oracle error that got us here.
    return shared;
  }

  if (managedSecretArn) {
    // Someone has since handed the password to RDS. That is a supportable
    // configuration, but MAT resolves the secret by the deterministic name
    // above, and RDS's own secret is at an `rds!db-…` name it generates — so
    // MAT is now reading a secret that no longer governs anything.
    return (
      `${shared} This instance has since been switched to an RDS-managed master password: RDS owns the secret ` +
      `${managedSecretArn}, and ${secretName} is now a stale copy that governs nothing. MAT, the IAM policy's ` +
      `resource ARN, and the migration-sync stack's DMS Target endpoint all resolve the credential by the name ` +
      `${secretName}, so this cannot be fixed by pointing MAT at the managed secret. Either turn off ` +
      `'--manage-master-user-password' and reset the master password to the value in ${secretName}, or copy ` +
      `RDS's generated password into ${secretName} — noting that RDS's generator does not exclude the ` +
      `characters DMS forbids in an endpoint password (; . : + { } * & , % \\), so a rotation can break the ` +
      `DMS Target endpoint on its own.`
    );
  }

  return (
    `${shared} This instance's master password is NOT RDS-managed (MasterUserSecret is empty), which is what the ` +
    `stack intends — so ${secretName} is the authority and it currently disagrees with the instance. Reset both, ` +
    `in this order: write the new password into ${secretName} with 'aws secretsmanager put-secret-value' (supply ` +
    `it on stdin, never as a command-line argument), then 'aws rds modify-db-instance --db-instance-identifier ` +
    `${instanceId} --master-user-password <same value> --apply-immediately'. Re-running 'cdk deploy' will not do ` +
    `this: the stack's generated password is only evaluated when the secret is first created.`
  );
}

/**
 * Confirm the Target credential works before a task starts using it (I-23).
 *
 * One `SELECT 1 FROM DUAL` at the top of every Target-side task, so a
 * secret/instance password split is reported once, at the point where it can be
 * acted on, and named for what it is. Without this the same ORA-01017 arrives
 * from whichever PL/SQL call happens to run first — inside a DataPump kickoff, a
 * checksum query, an rdsadmin download — where it reads as a problem with that
 * step.
 *
 * Only authentication failures are translated. Anything else (ORA-12514 from a
 * wrong service name, a network timeout) is re-thrown untouched: this probe is
 * not a general connectivity check and must not claim to explain failures it
 * knows nothing about.
 */
export async function assertTargetCredentialsUsable(params: {
  connectString: string;
  projectName: string;
  endpointAddress: string | undefined;
  credentials: AwsCredentialIdentityProvider;
  region: string;
}): Promise<void> {
  const result = await runSqlInline(
    params.connectString,
    'SELECT 1 FROM DUAL;',
  );
  if (!isTargetAuthFailure(result.errors)) return;

  const codes = formatSqlErrors(result.errors);
  throw new Error(
    `Cannot authenticate to the Target RDS instance (${codes}). ` +
      (await describeTargetAuthFailure({
        projectName: params.projectName,
        endpointAddress: params.endpointAddress,
        credentials: params.credentials,
        region: params.region,
      })),
  );
}
