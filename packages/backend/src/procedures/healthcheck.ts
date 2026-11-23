/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import { writeLeaseStatus } from '../services/sqlite/write-lease.js';

/**
 * The load balancer's health check (`/api/healthcheck`).
 *
 * Deliberately **not** gated on holding the cross-instance write lease, even
 * though this instance cannot write without it. The deploy launches the
 * replacement alongside the outgoing instance and only terminates the outgoing
 * one once the replacement is healthy — so if health required the lease, the
 * replacement would wait for a lease the outgoing instance releases only after
 * the replacement is healthy. Neither could proceed.
 *
 * An instance without the lease still serves every read correctly, which is the
 * overwhelming majority of traffic, so `ok` is the honest answer. The lease
 * state rides along in the body so a stalled handoff is visible without having
 * to read instance logs.
 */
export const healthcheck = publicProcedure.query(() => {
  const lease = writeLeaseStatus();
  return { status: 'ok', writer: lease.held, lease };
});
