/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { SourceDbSecretSchema } from './source-db-secret.js';

export const SqlServerSourceDbSecretSchema = SourceDbSecretSchema.extend({
  trustServerCertificate: z.boolean().default(false),
});
export type ISqlServerSourceDbSecret = z.TypeOf<
  typeof SqlServerSourceDbSecretSchema
>;
