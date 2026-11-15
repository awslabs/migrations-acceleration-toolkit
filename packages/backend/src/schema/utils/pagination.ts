/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import z from 'zod';

export const PaginationSchema = z.object({
  cursor: z.string().optional(),
});
