/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { createJwtPlugin } from ':mat/common';
import { initTRPC } from '@trpc/server';

export const t = initTRPC

  .context<{
    request?: { headers: Record<string, any>; url?: string; host: string };
  }>()
  .create();

export const publicProcedure = t.procedure.concat(createJwtPlugin());
