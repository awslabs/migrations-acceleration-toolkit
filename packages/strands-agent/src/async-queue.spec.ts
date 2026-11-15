/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { AsyncQueue } from './async-queue.js';

const collect = async <T>(q: AsyncQueue<T>): Promise<T[]> => {
  const out: T[] = [];
  for await (const v of q) out.push(v);
  return out;
};

describe('AsyncQueue', () => {
  it('delivers buffered and live items in order, then completes', async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    q.push(2);
    const result = collect(q);
    q.push(3);
    q.finish();
    expect(await result).toEqual([1, 2, 3]);
  });

  it('rejects a consumer that is already waiting when aborted', async () => {
    const q = new AsyncQueue<number>();
    const it = q[Symbol.asyncIterator]();
    const pending = it.next();
    q.abort(new Error('boom'));
    await expect(pending).rejects.toThrow('boom');
  });

  it('drains items produced before the abort, rejects once, then completes', async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    q.abort(new Error('late failure'));
    const it = q[Symbol.asyncIterator]();
    expect(await it.next()).toEqual({ value: 1, done: false });
    await expect(it.next()).rejects.toThrow('late failure');
    expect(await it.next()).toEqual({ value: undefined, done: true });
  });

  it('completes after an abort delivered to a waiting consumer', async () => {
    const q = new AsyncQueue<number>();
    const it = q[Symbol.asyncIterator]();
    const pending = it.next();
    q.abort(new Error('boom'));
    await expect(pending).rejects.toThrow('boom');
    expect(await it.next()).toEqual({ value: undefined, done: true });
  });

  it('ignores pushes after finish and rejects a second pending consumer', async () => {
    const q = new AsyncQueue<number>();
    const it = q[Symbol.asyncIterator]();
    const first = it.next();
    await expect(it.next()).rejects.toThrow('single pending consumer');
    q.finish();
    q.push(99);
    expect(await first).toEqual({ value: undefined, done: true });
  });
});
