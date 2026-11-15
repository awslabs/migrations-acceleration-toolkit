/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for recommendDeveloperForNonProd — the environment-driven edition
 * recommendation applied before sizing. Non-production deployments of a paid
 * edition (Standard/Enterprise) are steered to the free Developer Edition,
 * while production and already-Developer sources are left to the normal flow.
 */
import { describe, expect, it } from 'vitest';

import { recommendDeveloperForNonProd } from './downgrade-decision.js';

describe('recommendDeveloperForNonProd', () => {
  it('recommends Developer Edition for a non-prod Standard source', () => {
    const trail: string[] = [];
    expect(
      recommendDeveloperForNonProd('standard-edition', 'non-prod', trail),
    ).toBe('developer-edition');
    expect(trail.join(' ')).toContain('Developer Edition');
  });

  it('recommends Developer Edition for a non-prod Enterprise source', () => {
    expect(
      recommendDeveloperForNonProd('enterprise-edition', 'non-prod', []),
    ).toBe('developer-edition');
  });

  it('leaves production sources unchanged', () => {
    expect(
      recommendDeveloperForNonProd('enterprise-edition', 'prod', []),
    ).toBeUndefined();
    expect(
      recommendDeveloperForNonProd('standard-edition', 'prod', []),
    ).toBeUndefined();
  });

  it('leaves sources unchanged when environment is unset', () => {
    expect(
      recommendDeveloperForNonProd('standard-edition', undefined, []),
    ).toBeUndefined();
  });

  it('does not re-recommend for an already-Developer non-prod source', () => {
    expect(
      recommendDeveloperForNonProd('developer-edition', 'non-prod', []),
    ).toBeUndefined();
  });

  it('does not apply to a non-prod Web edition source', () => {
    expect(
      recommendDeveloperForNonProd('web-edition', 'non-prod', []),
    ).toBeUndefined();
  });
});
