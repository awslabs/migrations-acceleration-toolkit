/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { add, getAddResult } from './procedures/add.js';
import { wait, getWaitState } from './procedures/wait.js';
import {
  approve,
  getApproveState,
  submitApproval,
} from './procedures/approve.js';
import { concat, getConcatResult } from './procedures/concat.js';
import { t } from './init.js';

export const router = t.router;

export const appRouter = router({
  add,
  getAddResult,
  wait,
  getWaitState,
  approve,
  getApproveState,
  submitApproval,
  concat,
  getConcatResult,
});

export type AppRouter = typeof appRouter;
