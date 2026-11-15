/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  SOURCE_HOST_LIMIT,
  sourceHostKey,
  withSourceHostSlot,
} from './host-pool.js';

/** A piece of work that runs until released, recording when it was running. */
function gate(running: string[], name: string) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  return {
    release,
    work: async () => {
      running.push(name);
      await released;
      running.splice(running.indexOf(name), 1);
    },
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('withSourceHostSlot', () => {
  it('runs at most the limit on one host and starts the next when one ends', async () => {
    const running: string[] = [];
    const [a, b, c] = ['a', 'b', 'c'].map((n) => gate(running, n));
    const done = [a, b, c].map((g) => withSourceHostSlot('host:x', g.work));
    await tick();
    expect(running).toEqual(['a', 'b']);

    a.release();
    await tick();
    expect(running).toEqual(['b', 'c']);

    b.release();
    c.release();
    await Promise.all(done);
  });

  it('does not hold up a different host', async () => {
    const running: string[] = [];
    const [a, b, c] = ['a', 'b', 'c'].map((n) => gate(running, n));
    const done = [
      withSourceHostSlot('host:x', a.work),
      withSourceHostSlot('host:x', b.work),
      withSourceHostSlot('host:y', c.work),
    ];
    await tick();
    expect(running).toEqual(['a', 'b', 'c']);
    [a, b, c].forEach((g) => g.release());
    await Promise.all(done);
  });

  it('hands a freed slot to the one waiting before any newcomer', async () => {
    const running: string[] = [];
    const [a, b, waiting, late] = ['a', 'b', 'waiting', 'late'].map((n) =>
      gate(running, n),
    );
    const done = [a, b, waiting].map((g) =>
      withSourceHostSlot('host:x', g.work),
    );
    await tick();
    a.release();
    done.push(withSourceHostSlot('host:x', late.work));
    await tick();
    expect(running).toEqual(['b', 'waiting']);

    b.release();
    waiting.release();
    await tick();
    expect(running).toEqual(['late']);
    late.release();
    await Promise.all(done);
  });

  it('never runs more than the limit when two holders end in the same tick', async () => {
    const running: string[] = [];
    let max = 0;
    const tracked = (g: ReturnType<typeof gate>) => async () => {
      const p = g.work();
      max = Math.max(max, running.length);
      await p;
    };
    const [a, b, w1, w2, late1, late2] = ['a', 'b', 'w1', 'w2', 'l1', 'l2'].map(
      (n) => gate(running, n),
    );
    const done = [a, b, w1, w2].map((g) =>
      withSourceHostSlot('host:x', tracked(g)),
    );
    await tick();
    // Both holders end together: the woken waiters must not land in a state
    // a new caller no longer sees.
    a.release();
    b.release();
    done.push(
      withSourceHostSlot('host:x', tracked(late1)),
      withSourceHostSlot('host:x', tracked(late2)),
    );
    await tick();
    expect(running).toEqual(['w1', 'w2']);
    expect(max).toBeLessThanOrEqual(SOURCE_HOST_LIMIT);
    [w1, w2, late1, late2].forEach((g) => g.release());
    await Promise.all(done);
    expect(max).toBeLessThanOrEqual(SOURCE_HOST_LIMIT);
  });

  it('frees the slot when the work throws', async () => {
    for (let i = 0; i < SOURCE_HOST_LIMIT; i++) {
      await expect(
        withSourceHostSlot('host:x', async () => {
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
    }
    await expect(withSourceHostSlot('host:x', async () => 'ok')).resolves.toBe(
      'ok',
    );
  });
});

describe('sourceHostKey', () => {
  it('treats the same host written differently as one host', () => {
    expect(sourceHostKey('a', ' Source-EC2-A ')).toBe(
      sourceHostKey('b', 'source-ec2-a'),
    );
  });

  it('counts a database with no recorded host as a host of its own', () => {
    expect(sourceHostKey('a', undefined)).not.toBe(
      sourceHostKey('b', undefined),
    );
    expect(sourceHostKey('a', '  ')).toBe('db:a');
  });
});
