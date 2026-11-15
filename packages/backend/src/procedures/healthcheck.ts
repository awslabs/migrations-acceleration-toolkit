/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';

export const healthcheck = publicProcedure.query(() => {
  return { status: 'ok' };
});
