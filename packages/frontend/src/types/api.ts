/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { AppRouter } from ':mat/backend';
import type { inferRouterOutputs } from '@trpc/server';

/** All tRPC procedure return types, keyed by router path. */
export type RouterOutputs = inferRouterOutputs<AppRouter>;

/** A single task entry returned by `backend.tasks.list`. */
export type TaskItem = RouterOutputs['tasks']['list']['tasks'][number];

/** A single migration as returned by `backend.migrations.listMigrations`. */
export type MigrationSummary =
  RouterOutputs['migrations']['listMigrations']['migrations'][number];

/** A single workflow-version summary as returned by `backend.workflows.get`. */
export type WorkflowVersionSummary =
  RouterOutputs['workflows']['get']['versions'][number];
