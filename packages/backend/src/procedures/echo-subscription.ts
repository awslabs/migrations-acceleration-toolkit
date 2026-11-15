/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import { EchoInputSchema, EchoOutputSchema } from '../schema/index.js';
import { zAsyncIterable } from ':mat/common';

// Example subsciption
export const echoSubscription = publicProcedure
  .input(EchoInputSchema)
  .output(
    zAsyncIterable({
      yield: EchoOutputSchema,
      tracked: false,
    }),
  )
  .subscription(async function* (opts) {
    for (let count = 0; count < 100; count++) {
      yield { result: `${count}: ${opts.input.message}` };
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  });
