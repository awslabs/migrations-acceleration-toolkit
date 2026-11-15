/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi } from 'vitest';
import {
  DbcCalculatorError,
  postDbcCalculation,
  redactedExcerpt,
  type FetchLike,
} from './client.js';
import type { DbcRequest } from './types.js';

const REQUEST = {
  dbc_model: 'cmdb',
  userId: 'alice',
  user_key: 'SECRET-KEY',
} as unknown as DbcRequest;

function response(status: number, body: unknown): ReturnType<FetchLike> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });
}

const OK_BODY = {
  summary: {
    totalServerCount: 1,
    totalVCPUs: 16,
    onPremBreakdown: { labor_cost: 92580, network_cost: 1 },
    totalAnnualLaborCost: 42273,
    extra_field_upstream_added: true,
  },
  instanceGroups: [
    {
      serverName: 'DB1',
      vcpu: 16,
      AnnualRDSLaborCost: 6763.61,
      pricingError: false,
      pricingNote: '',
      AnnualInstanceCost: 9445.03,
    },
  ],
  report_id: 'abc',
};

describe('postDbcCalculation', () => {
  it('POSTs the JSON body and parses the labor fields', async () => {
    const fetchImpl = vi.fn<FetchLike>(() => response(200, OK_BODY));
    const out = await postDbcCalculation(
      'https://dbc.example/api',
      'api-key',
      REQUEST,
      {
        fetchImpl,
      },
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://dbc.example/api');
    expect(init.method).toBe('POST');
    expect(init.headers['content-type']).toBe('application/json');
    expect(init.headers['x-api-key']).toBe('api-key');
    expect(JSON.parse(init.body)).toEqual(REQUEST);
    expect(out.summary).toMatchObject({
      totalServerCount: 1,
      onPremBreakdown: { labor_cost: 92580 },
    });
    expect(out.instanceGroups).toEqual([
      expect.objectContaining({
        serverName: 'DB1',
        vcpu: 16,
        AnnualRDSLaborCost: 6763.61,
      }),
    ]);
    expect(out.report_id).toBe('abc');
  });

  it('throws DbcCalculatorError with the status and a redacted body excerpt on non-2xx', async () => {
    // A misbehaving endpoint might echo the request (which carries the
    // credentials) back in its error body — the excerpt must redact them.
    const echoed = JSON.stringify({
      error: 'bad key',
      echo: { user_key: 'SECRET-KEY', apiKey: 'api-key', userId: 'alice' },
    });
    const fetchImpl: FetchLike = () => response(403, echoed);
    const err = await postDbcCalculation(
      'https://dbc.example/api',
      'api-key',
      REQUEST,
      {
        fetchImpl,
      },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DbcCalculatorError);
    expect((err as DbcCalculatorError).status).toBe(403);
    expect((err as Error).message).toContain('HTTP 403');
    expect((err as Error).message).toContain('bad key');
    expect((err as Error).message).not.toContain('SECRET-KEY');
    expect((err as Error).message).not.toContain('api-key');
    expect((err as Error).message).not.toContain('alice');
  });

  it('throws on non-JSON and on unexpected shapes, redacting the body excerpt', async () => {
    const nonJson = await postDbcCalculation(
      'https://dbc.example/api',
      'api-key',
      REQUEST,
      {
        fetchImpl: () =>
          response(200, '<html>login user_key=SECRET-KEY</html>'),
      },
    ).catch((e: unknown) => e);
    expect(nonJson).toBeInstanceOf(DbcCalculatorError);
    expect((nonJson as Error).message).toContain('<html>login user_key=***');
    expect((nonJson as Error).message).not.toContain('SECRET-KEY');
    const badShape = await postDbcCalculation(
      'https://dbc.example/api',
      'api-key',
      REQUEST,
      { fetchImpl: () => response(200, { response: { nope: 1 } }) },
    ).catch((e: unknown) => e);
    expect(badShape).toBeInstanceOf(DbcCalculatorError);
    expect((badShape as Error).message).toContain('summary');
    expect((badShape as Error).message).toContain('{"response":{"nope":1}}');
  });

  it('does not classify a non-timeout abort as a timeout', async () => {
    const fetchImpl: FetchLike = async () => {
      const err = new Error('aborted by caller');
      err.name = 'AbortError';
      throw err;
    };
    await expect(
      postDbcCalculation('https://dbc.example/api', 'api-key', REQUEST, {
        fetchImpl,
      }),
    ).rejects.toThrow('aborted by caller');
  });

  it('times out via the abort signal', async () => {
    const fetchImpl: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    await expect(
      postDbcCalculation('https://dbc.example/api', 'api-key', REQUEST, {
        fetchImpl,
        timeoutMs: 5,
      }),
    ).rejects.toThrow(/timed out/);
  });
});

describe('redactedExcerpt', () => {
  it('redacts secrets, collapses whitespace and truncates long bodies', () => {
    expect(redactedExcerpt('a  b\n c KEY d', ['KEY', ''])).toBe('a b c *** d');
    const long = 'x'.repeat(1000);
    const out = redactedExcerpt(long, []);
    expect(out.length).toBeLessThan(300);
    expect(out).toContain('(1000 bytes)');
  });
});
