/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { AppRouter } from ':mat/backend';
import type { inferProcedureOutput } from '@trpc/server';

type ListMigrationsOutput = inferProcedureOutput<
  AppRouter['migrations']['listMigrations']
>;

export type Migration = ListMigrationsOutput['migrations'][number];

export type MigrationStatus = Migration['status'];
