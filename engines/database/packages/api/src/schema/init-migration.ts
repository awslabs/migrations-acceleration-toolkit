/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { TaskEnvelopeSchema } from './task.js';

/**
 * Schema for the initMigration sync task input.
 * Per MAT spec, sync tasks receive input and token in the request body.
 * This task accepts no input parameters.
 */
export const InitMigrationInputSchema = TaskEnvelopeSchema.pick({
  token: true,
}).extend({
  input: z.object({}).describe('No input required'),
});

export type IInitMigrationInput = z.TypeOf<typeof InitMigrationInputSchema>;

/**
 * Schema for the initMigration sync task output.
 * Returns a generated migrationId UUID.
 */
export const InitMigrationOutputSchema = z.object({
  migrationId: z.string().uuid().describe('Generated migration UUID'),
});

export type IInitMigrationOutput = z.TypeOf<typeof InitMigrationOutputSchema>;
