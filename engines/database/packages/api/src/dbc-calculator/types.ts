/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Wire types for the DBC calculator API ("cmdb" model) — the subset MAT sends
 * and reads. The API returns far more (instance/storage/licence breakdowns);
 * only the labor-cost figures are modelled here, everything else is passed
 * through untyped so schema additions upstream never break parsing.
 *
 * Vocabulary below was verified against the live API on 2026-10-18.
 */
import { z } from 'zod';

export const DBC_MODEL = 'cmdb' as const;

export type DbcEngine = 'Oracle' | 'SQL Server';

/** Editions the API accepts for both the source and the target database. */
export type DbcEdition = 'Enterprise' | 'Standard Edition 2' | 'Standard';

/** LI = License Included, BYOL = Oracle bring-your-own-license, BYOM = SQL Server bring-your-own-media. */
export type DbcLicenseModel = 'LI' | 'BYOL' | 'BYOM';

export interface DbcServer {
  /** Must be unique within a request: the response is matched back by it. */
  serverName: string;
  sourceDbEngine: DbcEngine;
  sourceDbEdition: DbcEdition;
  sourceLocation: 'On-Premises';
  targetDbEngine: DbcEngine;
  targetDbEdition: DbcEdition;
  targetLicenseModel: DbcLicenseModel;
  /** Source storage in GB. */
  storage: number;
  /** Source vCPUs; also the size DBC picks the target instance for. */
  vcpu: number;
  cpuUtilization: number;
  /** Empty string lets DBC choose the instance type. */
  targetInstanceType: string;
  deploymentOption: 'Single-AZ' | 'Multi-AZ';
}

export interface DbcRequest {
  dbc_model: typeof DBC_MODEL;
  userId: string;
  user_key: string;
  customer_name: string;
  opportunity_id: string;
  aws_region: string;
  tcoHorizon: 1 | 3 | 5;
  include_license_support_cost: boolean;
  servers: DbcServer[];
}

/** Coerce a numeric-or-missing value; the API mixes ints, floats and nulls. */
const usd = z.number().nullable().optional();

/**
 * One priced server. `vcpu` is the vCPU count of the instance DBC chose, and
 * `AnnualRDSLaborCost` is the labor to operate it for a year. When DBC could
 * not price the server (`pricingError`) it reports every cost as 0, labor
 * included, and explains why in `pricingNote`.
 */
export const DbcInstanceGroupSchema = z
  .object({
    serverName: z.string(),
    vcpu: usd,
    AnnualRDSLaborCost: usd,
    pricingError: z.boolean().optional(),
    pricingNote: z.string().optional(),
  })
  .passthrough();
export type DbcInstanceGroup = z.infer<typeof DbcInstanceGroupSchema>;

/**
 * Source-side labor is only reported as a request total under
 * `summary.onPremBreakdown.labor_cost`. `totalServerCount` tells whether DBC
 * actually priced the servers it was sent — the API answers an empty default
 * calculation (0 servers, 0 labor) rather than an error when it ignores the
 * input.
 */
export const DbcSummarySchema = z
  .object({
    totalServerCount: z.number().optional(),
    onPremBreakdown: z.object({ labor_cost: usd }).passthrough().optional(),
  })
  .passthrough();

export const DbcResponseSchema = z
  .object({
    summary: DbcSummarySchema,
    instanceGroups: z.array(DbcInstanceGroupSchema).optional(),
    report_id: z.string().optional(),
  })
  .passthrough();

export type DbcResponse = z.infer<typeof DbcResponseSchema>;
