/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  resolveCalculatorConfig,
  fallbackCalculatorConfig,
  resolveUnbundledLicensing,
  __resetCalculatorConfigCache,
} from './calculator-config';

const CONFIG_URL = 'https://calculator.aws/FrontEndUI/prod-us-east-1.json';

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    json: async () => body,
  } as unknown as Response;
}

function formData(version: string, gp3Min: number, gp3Max: number) {
  return {
    version,
    templates: [
      {
        cards: [
          {
            inputSection: {
              components: [
                {
                  type: 'input',
                  id: 'gp3Iops',
                  validations: { minValue: gp3Min, maxValue: gp3Max },
                },
                {
                  type: 'input',
                  id: 'gp3Throughput',
                  validations: { minValue: 125, maxValue: 1000 },
                },
                {
                  type: 'input',
                  id: 'provisioningIOPS',
                  validations: { minValue: 1000, maxValue: 256000 },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

beforeEach(() => {
  __resetCalculatorConfigCache();
});
afterEach(() => {
  vi.restoreAllMocks();
  __resetCalculatorConfigCache();
});

describe('resolveCalculatorConfig', () => {
  it('reads the saveAs endpoint + version + bounds from the live config', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === CONFIG_URL) {
        return jsonResponse({
          CONTENT: {
            RESOURCES: {
              SAVE_ESTIMATES_API: 'https://new-host.example.com/Prod/v9/saveAs',
              SERVICE_DEFINITION_DOMAIN_URL: 'https://svc.example.com',
            },
          },
        });
      }
      if (url.includes('amazonRDSForSQLServer')) {
        return jsonResponse(formData('9.9.9', 4000, 20000));
      }
      // Oracle
      return jsonResponse(formData('8.8.8', 12000, 64000));
    });
    vi.stubGlobal('fetch', fetchMock);

    const cfg = await resolveCalculatorConfig(0);
    expect(cfg.saveAsEndpoint).toBe(
      'https://new-host.example.com/Prod/v9/saveAs',
    );
    expect(cfg.schema.sqlserver.version).toBe('9.9.9');
    expect(cfg.schema.sqlserver.gp3IopsMin).toBe(4000);
    expect(cfg.schema.sqlserver.gp3IopsMax).toBe(20000);
    expect(cfg.schema.oracle.version).toBe('8.8.8');
    expect(cfg.schema.oracle.gp3IopsMax).toBe(64000);
  });

  it('falls back to last-known-good on fetch failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    const cfg = await resolveCalculatorConfig(0);
    const fb = fallbackCalculatorConfig();
    expect(cfg.saveAsEndpoint).toBe(fb.saveAsEndpoint);
    expect(cfg.schema.sqlserver.version).toBe(fb.schema.sqlserver.version);
    expect(cfg.schema.oracle.gp3IopsMin).toBe(fb.schema.oracle.gp3IopsMin);
  });

  it('falls back when the config JSON lacks the endpoint key', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ CONTENT: { RESOURCES: {} } })),
    );
    const cfg = await resolveCalculatorConfig(0);
    expect(cfg.saveAsEndpoint).toBe(fallbackCalculatorConfig().saveAsEndpoint);
  });

  it('caches within the TTL and refetches after it expires', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === CONFIG_URL) {
        return jsonResponse({
          CONTENT: {
            RESOURCES: {
              SAVE_ESTIMATES_API: 'https://host/saveAs',
              SERVICE_DEFINITION_DOMAIN_URL: 'https://svc',
            },
          },
        });
      }
      return jsonResponse(formData('1.0.0', 3000, 16000));
    });
    vi.stubGlobal('fetch', fetchMock);

    await resolveCalculatorConfig(0);
    const callsAfterFirst = fetchMock.mock.calls.length;
    await resolveCalculatorConfig(1000); // within TTL → cached, no new fetches
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
    await resolveCalculatorConfig(60 * 60 * 1000); // past TTL → refetch
    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });
});

describe('fallbackCalculatorConfig', () => {
  it('provides usable defaults with no network', () => {
    const fb = fallbackCalculatorConfig();
    expect(fb.saveAsEndpoint).toMatch(/^https:\/\//);
    expect(fb.schema.sqlserver.serviceCode).toBe('amazonRDSForSQLServer');
    expect(fb.schema.oracle.serviceCode).toBe('amazonRdsForOracle');
    expect(fb.schema.sqlserver.gp3IopsMin).toBe(3000);
    expect(fb.schema.oracle.gp3IopsMin).toBe(12000);
  });
});

describe('resolveUnbundledLicensing', () => {
  const REGION = 'US East (Ohio)';

  function aggResponse(entries: Array<[string, string]>) {
    // entries: [instanceType, unbundledValue]
    return {
      ok: true,
      json: async () => ({
        aggregations: entries.map(([it, ub]) => ({
          selectors: {
            'License Model': 'License included',
            'Instance Type': it,
            'Unbundled Licensing': ub,
          },
        })),
      }),
    } as unknown as Response;
  }

  it('returns FALSE when the assessment did not mark it unbundled', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(
      await resolveUnbundledLicensing(false, 'db.r7i.xlarge', REGION, 0),
    ).toBe(false);
  });

  it('returns TRUE when the instance is in the calculator TRUE set', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        aggResponse([
          ['db.r7i.xlarge', 'TRUE'],
          ['db.r6i.large', 'FALSE'],
        ]),
      ),
    );
    expect(
      await resolveUnbundledLicensing(true, 'db.r7i.xlarge', REGION, 0),
    ).toBe(true);
  });

  it('returns FALSE when the instance is NOT TRUE-capable (the bug)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        aggResponse([
          ['db.r7i.xlarge', 'TRUE'],
          ['db.r6i.large', 'FALSE'],
        ]),
      ),
    );
    // Assessment says unbundled, but the calculator only prices r6i as FALSE →
    // must send FALSE so the estimate doesn't error on load.
    expect(
      await resolveUnbundledLicensing(true, 'db.r6i.large', REGION, 0),
    ).toBe(false);
  });

  it('falls back to the family allowlist when aggregations are unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    // r7i is a known unbundled family; r5 is not.
    expect(
      await resolveUnbundledLicensing(true, 'db.r7i.xlarge', REGION, 0),
    ).toBe(true);
    expect(
      await resolveUnbundledLicensing(true, 'db.r5.large', REGION, 0),
    ).toBe(false);
  });
});
