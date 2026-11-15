/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

/** The `<project>-source-db-credentials` secret the customer fills in after
 * deploying. Each engine adds the fields its client needs. */
export const SourceDbSecretSchema = z.object({
  host: z.string(),
  port: z.number(),
  username: z.string(),
  password: z.string(),
});
