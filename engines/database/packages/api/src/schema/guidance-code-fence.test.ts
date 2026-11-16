/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';

import { codeFence } from './guidance-code-fence.js';

describe('a code fence', () => {
  it.each(['<a>, <b>', 'say "hi"', '`<host>`', '<domain>\\<name>', 'a&amp;b'])(
    'refuses to name %s, which its words could not carry',
    (placeholder) => {
      expect(() => codeFence('bash', 'x', [placeholder])).toThrow(
        JSON.stringify(placeholder),
      );
    },
  );
});
