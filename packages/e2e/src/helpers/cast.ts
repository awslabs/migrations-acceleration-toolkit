/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The cast of users these specs collaborate with, and what each is supposed to be able to
 * do. One place, so a spec asserts against the same description the setup built from — and
 * so "who should see this?" is answerable by reading a table rather than by tracing setup
 * code.
 */

/** A role held platform-wide, granted through the `mat-admins` group or an assignment. */
export type SystemRole =
  | 'System Admin'
  | 'Workflow Manager'
  | 'Migration Manager'
  | 'Report Manager';

export interface CastMember {
  /** Key used in specs and fixture names. */
  readonly key: string;
  /** Cognito username (an email, as the pool expects). */
  readonly username: string;
  /** Cognito groups to put them in — `mat-admins` confers System Admin (R8). */
  readonly groups: readonly string[];
  /** System roles to assign directly through the API. */
  readonly systemRoles: readonly SystemRole[];
  /** What this user is for, in one line. */
  readonly purpose: string;
}

/**
 * Deliberately six users, because the interesting cases are all about *combinations*:
 * platform-wide power without migration membership (manager), migration membership
 * without platform power (owner, operator, reader), both (sysadmin), and neither
 * (outsider). Anything less cannot tell "denied because of scope" apart from "denied
 * because of permission".
 */
export const CAST = {
  sysadmin: {
    key: 'sysadmin',
    username: 'rbac-e2e-sysadmin@example.com',
    groups: ['mat-admins'],
    systemRoles: [],
    purpose:
      'System Admin via the mat-admins group: every action, every migration (R8).',
  },
  migrationManager: {
    key: 'migrationManager',
    username: 'rbac-e2e-migration-manager@example.com',
    groups: [],
    systemRoles: ['Migration Manager'],
    purpose:
      'Creates, starts, cancels and deletes migrations and sees them all — but administers none.',
  },
  workflowManager: {
    key: 'workflowManager',
    username: 'rbac-e2e-workflow-manager@example.com',
    groups: [],
    systemRoles: ['Workflow Manager'],
    purpose:
      'Authors workflows; holds nothing over migrations, so sees none of them.',
  },
  owner: {
    key: 'owner',
    username: 'rbac-e2e-owner@example.com',
    groups: [],
    systemRoles: ['Migration Manager'],
    purpose:
      'Creates the fixture migration, so it owns it and holds Migration Admin there (R3).',
  },
  operator: {
    key: 'operator',
    username: 'rbac-e2e-operator@example.com',
    groups: [],
    systemRoles: [],
    purpose:
      'Granted a custom role in the fixture migration carrying one engine task (R5).',
  },
  reader: {
    key: 'reader',
    username: 'rbac-e2e-reader@example.com',
    groups: [],
    systemRoles: [],
    purpose:
      'Granted view-only in the fixture migration: sees it, changes nothing.',
  },
  outsider: {
    key: 'outsider',
    username: 'rbac-e2e-outsider@example.com',
    groups: [],
    systemRoles: [],
    purpose:
      'Holds nothing anywhere — the control for "authenticated is not authorised".',
  },
} as const satisfies Record<string, CastMember>;

export type CastKey = keyof typeof CAST;

export const castMembers: readonly CastMember[] = Object.values(CAST);

/** The custom role the operator holds in the fixture migration. */
export const OPERATOR_ROLE = {
  name: 'E2E Task Operator',
  /**
   * The discovery task plus the read that makes the migration visible. Named explicitly
   * rather than using `migration:*` so the spec can prove a *narrow* grant works, which is
   * acceptance criterion 3.
   */
  permissions: ['migration:details.view', 'mat-database:discovery'],
} as const;

/** The view-only role the reader holds in the fixture migration. */
export const READER_ROLE = {
  name: 'E2E Reader',
  permissions: ['migration:details.view'],
} as const;
