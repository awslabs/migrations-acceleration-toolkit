/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Async queue that bridges callback-style producers into an async iterator.
 *
 * Used by the agent runtime to expose the harness's push-based update stream
 * as the pull-based `AsyncIterable<InvokeOutput>` the tRPC subscription
 * consumes.
 *
 * Single consumer: buffered items are delivered in order, then `finish()`
 * completes the iterator and `abort(err)` rejects it — including a consumer
 * that is already blocked in `next()`. The abort error is delivered exactly
 * once; any `next()` after that reports `done`, so a consumer that catches the
 * rejection still reaches a terminal state.
 */
export class AsyncQueue<T> implements AsyncIterable<T> {
  private queue: T[] = [];
  private waiter: {
    resolve: (value: IteratorResult<T>) => void;
    reject: (error: Error) => void;
  } | null = null;
  private done = false;
  private error: Error | null = null;

  push(value: T): void {
    if (this.done) return;
    if (this.waiter) {
      const { resolve } = this.waiter;
      this.waiter = null;
      resolve({ value, done: false });
    } else {
      this.queue.push(value);
    }
  }

  finish(): void {
    if (this.done) return;
    this.done = true;
    if (this.waiter) {
      const { resolve } = this.waiter;
      this.waiter = null;
      resolve({ value: undefined as unknown as T, done: true });
    }
  }

  abort(err: Error): void {
    if (this.done) return;
    this.error = err;
    this.done = true;
    if (this.waiter) {
      // Wake a blocked consumer with the error rather than a silent end. The
      // error is consumed here; later next() calls complete with done.
      const { reject } = this.waiter;
      this.waiter = null;
      this.error = null;
      reject(err);
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        // Deliver what was produced before an abort, then surface the error.
        if (this.queue.length > 0) {
          return Promise.resolve({ value: this.queue.shift()!, done: false });
        }
        if (this.error) {
          const error = this.error;
          this.error = null;
          return Promise.reject(error);
        }
        if (this.done) {
          return Promise.resolve({
            value: undefined as unknown as T,
            done: true,
          });
        }
        if (this.waiter) {
          return Promise.reject(
            new Error('AsyncQueue supports a single pending consumer'),
          );
        }
        return new Promise<IteratorResult<T>>((resolve, reject) => {
          this.waiter = { resolve, reject };
        });
      },
    };
  }
}
