/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { DeveloperEditionInstanceClasses } from '../rds-client';
import { RdsInstanceSpec } from '../types';

/** Which Developer Edition variant a target maps to (2025 splits EE and SE). */
export type DeveloperVariant = 'ee' | 'se';

/**
 * Restrict candidates to the instance classes SQL Server Developer Edition
 * supports for the target version and variant.
 *
 * `supported` is resolved live from AWS — either the RDS Custom fleet that
 * serves Developer on 2019/2022, or the classes AWS publishes a Developer price
 * for (2025+). Which source was used is recorded in the event trail so the
 * provenance of a recommendation is never ambiguous.
 *
 * Pass `logDecision: false` for repeat calls within one sizing pass (e.g. the
 * memory-priority retry) so the trail states the class source once.
 */
export function filterDeveloperEditionInstances(
  candidates: RdsInstanceSpec[],
  supported: DeveloperEditionInstanceClasses | undefined,
  targetVersion: number,
  variant: DeveloperVariant,
  eventTrail: string[],
  logDecision = true,
): RdsInstanceSpec[] {
  const edition = `Developer Edition (${variant.toUpperCase()})`;

  if (!supported) {
    eventTrail.push(
      `${edition} instance classes for SQL Server ${targetVersion} are unavailable from AWS: neither an RDS Custom template nor published Developer pricing exists for this version, so no instance can be recommended...`,
    );
    return [];
  }

  if (logDecision) {
    const provenance =
      supported.source === 'rds-custom-orderable'
        ? `the ${supported.classes.size} classes currently orderable for RDS Custom SQL Server ${variant.toUpperCase()}`
        : `the ${supported.classes.size} classes AWS publishes '${supported.pricingEdition}' pricing for in this region`;
    eventTrail.push(
      `${edition} instance classes for SQL Server ${targetVersion} came from the live AWS API: ${provenance}. Restricting candidates to those...`,
    );
  }

  return candidates.filter((c) => supported.classes.has(c.instanceType));
}
