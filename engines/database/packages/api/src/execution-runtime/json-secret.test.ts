/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseJsonSecret } from './json-secret.js';

describe('parseJsonSecret', () => {
  const schema = z.object({
    password: z.string(),
    engine: z.enum(['sqlserver']),
  });

  it('names what is wrong with a secret without its value', () => {
    const read = (secretString: string) => {
      try {
        parseJsonSecret(secretString, schema, 'The source secret');
        return 'parsed';
      } catch (error) {
        return (error as Error).message;
      }
    };

    const notJson = read('password=S3cr3t!');
    expect(notJson).toBe('The source secret is not JSON.');
    const invalid = read('{"password": 42, "engine": "S3cr3t!"}');
    expect(invalid).toBe(
      'The source secret has a missing or invalid password, engine.',
    );
    expect(`${notJson} ${invalid}`).not.toContain('S3cr3t');
  });
});
