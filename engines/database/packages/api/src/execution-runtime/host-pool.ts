/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * How many heavy Source reads may run on one Source host at once: A1's
 * DataPump Export and AF3's Source-side validation, Hybrid mode only (MAT
 * does not connect to the Source in DBA mode). Not measured: a
 * wrong guess shows up as an Export that fills DATA_PUMP_DIR, which A1 stops
 * and reports, and the operator frees or extends the disk and retries.
 */
export const SOURCE_HOST_LIMIT = 2;

interface HostState {
  running: number;
  waiting: Array<() => void>;
}

// One pool for the engine process, across waves and migrations: two waves
// exporting from the same host share its disk. MAT runs as a single instance
// (packages/infra application-stack.ts); a second one would not see this.
const hosts = new Map<string, HostState>();

/**
 * The key one database's Source host is counted under. A database whose host
 * is not recorded counts as a host of its own until the inventory has one.
 */
export function sourceHostKey(
  dbIdentifier: string,
  sourceHost: string | undefined,
): string {
  const host = sourceHost?.trim().toLowerCase();
  return host ? `host:${host}` : `db:${dbIdentifier}`;
}

/**
 * Run `work` once the host has fewer than SOURCE_HOST_LIMIT runs going. A run
 * that ends hands its slot straight to the next in line, so a newcomer never
 * slips in between and the entry is only dropped once nobody holds or waits.
 */
export async function withSourceHostSlot<T>(
  hostKey: string,
  work: () => Promise<T>,
): Promise<T> {
  let state = hosts.get(hostKey);
  if (!state) {
    state = { running: 0, waiting: [] };
    hosts.set(hostKey, state);
  }
  if (state.running < SOURCE_HOST_LIMIT) state.running++;
  else await new Promise<void>((resolve) => state!.waiting.push(resolve));
  try {
    return await work();
  } finally {
    const next = state.waiting.shift();
    if (next) next();
    else if (--state.running === 0) hosts.delete(hostKey);
  }
}
