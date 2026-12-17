/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { createHash } from 'crypto';

/** Name prefix for the role MAT assumes cross-account to run the migration
 * steps. This role shows up in the customer's own IAM console. The `mat-`
 * prefix matches the rest of the fleet (`mat-asg`) and lets
 * the caller's `sts:AssumeRole` grant be scoped by prefix instead of
 * `Resource: '*'` — see `ec2-hosting.ts`. */
export const EXECUTOR_ROLE_PREFIX = 'mat-migration-executor-';

export const BACKUP_UPLOAD_ROLE_PREFIX = 'mat-backup-upload-';
/** Name prefix for the role RDS reads the landing bucket with. */
export const RDS_S3_ROLE_PREFIX = 'mat-rds-s3-';
export const BACKUP_WRITER_USER_PREFIX = 'mat-backup-writer-';
/** Name prefix for the RDS Custom instance profile and its role, which RDS
 * Custom requires to start with `AWSRDSCustom`. */
export const RDS_CUSTOM_INSTANCE_ROLE_PREFIX = 'AWSRDSCustom-mat-';

/** What a page that knows no project shows for it. */
export const PROJECT_PLACEHOLDER = '<project>';

/** The project's VPC, with the database's subnets and security group. */
export function networkStackName(projectName: string): string {
  assertProjectName(projectName, 'the network stack name');
  return `${projectName}-network`;
}

/** What only the migration needs, which Clean up deletes. */
export function migrationStackName(projectName: string): string {
  if (projectName !== PROJECT_PLACEHOLDER) {
    assertProjectName(projectName, 'the migration stack name');
  }
  return `${projectName}-migration`;
}

/** What the migration needs once the database exists, deleted before
 * {@link migrationStackName}'s stack. */
export function migrationSyncStackName(projectName: string): string {
  return `${migrationStackName(projectName)}-sync`;
}

/** IAM role names are capped at 64 characters. */
const IAM_ROLE_NAME_MAX_LENGTH = 64;
const ROLE_NAME_HASH_LENGTH = 8;

/**
 * Build a project-scoped IAM role name.
 *
 * IAM role names are account-global (an ARN has no region field), so a fixed
 * literal name collides the moment a second migration is deployed into the
 * same customer account: the second `cdk deploy` fails with
 * `EntityAlreadyExists`, and re-deploying the *same* database silently
 * overwrites the first role's trust policy. Hence the projectName.
 *
 * `sanitizeProjectName` only ever emits `[a-z0-9-]`, so the character class is
 * always legal for IAM and only the length can overflow. A plain truncation is
 * not safe — `orclcdb-very-long-name-a` and `…-b` would collapse onto one name
 * and reintroduce exactly the collision this naming exists to prevent — so an
 * overflowing name is truncated and given a deterministic suffix derived from
 * the **untruncated** projectName.
 *
 * MUST remain the single implementation shared by IaC generation and the
 * migration runtime (`executor-credentials.ts` builds the AssumeRole ARN with
 * it). If the two sides ever compute a name differently, the role the customer
 * deployed and the ARN MAT assumes diverge, and every migration step fails
 * with an AccessDenied that names no cause — the same silent failure this
 * naming was introduced to fix. For the same reason the hash must stay
 * deterministic (`sha256`, never `randomUUID`), and templates must receive the
 * computed name as an EJS variable rather than concatenating the prefix
 * themselves.
 */
export function scopedRoleName(prefix: string, projectName: string): string {
  return (
    prefix +
    fitProjectName(
      projectName,
      IAM_ROLE_NAME_MAX_LENGTH - prefix.length,
      `an IAM role name (prefix '${prefix}')`,
    )
  );
}

/** What sanitizeProjectName() makes: lowercase letters, digits and hyphens, none at either end. */
const PROJECT_NAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * Refuses a project name sanitizeProjectName() did not make. The names built
 * from it go into AWS resource names and into the commands MAT prints for
 * someone to run, so no caller can pass one that would break either.
 */
export function assertProjectName(projectName: string, name: string): void {
  if (!projectName) {
    throw new Error(
      `Cannot build ${name} from an empty projectName. ` +
        'sanitizeProjectName() returns an empty string when dbIdentifier contains no ' +
        '[a-z0-9-] characters, which would give every such migration the same ' +
        'account-global name — the collision this naming exists to prevent.',
    );
  }
  if (!PROJECT_NAME_RE.test(projectName)) {
    throw new Error(
      `Cannot build ${name} from the projectName "${projectName}": it can only have lowercase letters, digits and hyphens, as sanitizeProjectName() makes it.`,
    );
  }
}

/**
 * The project name for a name of limited length, shortened when longer than
 * `budget`, with a hash of the whole so two long names that share a prefix
 * stay distinct.
 */
export function fitProjectName(
  projectName: string,
  budget: number,
  name: string,
): string {
  assertProjectName(projectName, name);
  if (projectName.length <= budget) return projectName;
  const hash = createHash('sha256')
    .update(projectName)
    .digest('hex')
    .slice(0, ROLE_NAME_HASH_LENGTH);
  const head = projectName
    .slice(0, budget - ROLE_NAME_HASH_LENGTH - 1)
    .replace(/-+$/, '');
  return `${head}-${hash}`;
}
