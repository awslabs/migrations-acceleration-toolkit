/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Parses the Assessment Event Trail lines that the engine prints into structured
 * values, so cost specs can recompute expected yearly figures from the exact
 * inputs the engine used (rather than pinning fragile absolute dollar amounts).
 *
 * Line formats mirror packages/api/src/procedures/assessment.ts
 * (`computeInstanceCostEstimates` / `computeStorageYearlyCost` /
 * `computeReadReplicaYearlyCost`). Each regex is anchored to its bracket label so
 * a change to one line does not corrupt the others.
 */

export interface LicenseTrail {
  windowsPerVCpuHourUSD: number;
  windowsBillableVCpu: number;
  windowsHourlyUSD: number;
  sqlServerPerVCpuHourUSD: number;
  sqlServerBillableVCpu: number;
  sqlServerHourlyUSD: number;
  combinedHourlyUSD: number;
  licenseYearlyUSD: number;
}

export interface TrailValues {
  instanceType?: string;
  onDemandHourlyUSD?: number;
  multiAZ: boolean;
  license?: LicenseTrail;
  /** Total yearly storage cost as printed by the engine. */
  storageYearlyUSD?: number;
  savingsPlanHourlyUSD?: number;
  savingsPlanOmitted?: boolean;
  readReplicaYearlyUSD?: number;
  /** Yearly totals per pricing scenario, as printed. */
  scenarios: {
    onDemand?: number;
    ri1yrFull?: number;
    ri3yrFull?: number;
    ri3yrPartial?: number;
    ri3yrPartialRecurring?: number;
    savingsPlan1yr?: number;
  };
  /** Raw lines, for ad-hoc assertions (e.g. the gp3 baseline reason). */
  raw: string[];
}

const num = (s: string): number => Number(s.replace(/,/g, ''));

/** Extract the trailing `= $<total>/year` (or `/hr`) figure from a line. */
function trailingTotal(line: string): number | undefined {
  const m = line.match(/=\s*\$\s*([\d,]+(?:\.\d+)?)\s*\/\s*year/);
  return m ? num(m[1]) : undefined;
}

export function parseTrail(lines: string[]): TrailValues {
  const result: TrailValues = { multiAZ: false, scenarios: {}, raw: lines };

  for (const line of lines) {
    // [Cost Estimation] Instance: <type>, On-demand hourly rate: $<r>/hr
    let m = line.match(
      /\[Cost Estimation\] Instance:\s*(.+?),\s*On-demand hourly rate:\s*\$\s*([\d.,]+)\/hr/,
    );
    if (m) {
      result.instanceType = m[1].trim();
      result.onDemandHourlyUSD = num(m[2]);
      continue;
    }

    if (line.startsWith('[Multi-AZ]')) {
      result.multiAZ = true;
      continue;
    }

    // [License] Windows OS: $<r>/vCPU-hr × <n> vCPU = $<hourly>/hr
    m = line.match(
      /\[License\] Windows OS:\s*\$\s*([\d.,]+)\/vCPU-hr\s*×\s*([\d.,]+)\s*vCPU\s*=\s*\$\s*([\d.,]+)\/hr/,
    );
    if (m) {
      result.license = {
        ...(result.license ?? emptyLicense()),
        windowsPerVCpuHourUSD: num(m[1]),
        windowsBillableVCpu: num(m[2]),
        windowsHourlyUSD: num(m[3]),
      };
      continue;
    }

    // [License] SQL Server: $<r>/vCPU-hr × <n> vCPU (min 4 licensed cores) = $<hourly>/hr
    m = line.match(
      /\[License\] SQL Server:\s*\$\s*([\d.,]+)\/vCPU-hr\s*×\s*([\d.,]+)\s*vCPU.*?=\s*\$\s*([\d.,]+)\/hr/,
    );
    if (m) {
      result.license = {
        ...(result.license ?? emptyLicense()),
        sqlServerPerVCpuHourUSD: num(m[1]),
        sqlServerBillableVCpu: num(m[2]),
        sqlServerHourlyUSD: num(m[3]),
      };
      continue;
    }

    // [License] SQL Server: not billed by AWS — the customer supplies the
    // license (BYOM / Developer Edition) ...
    //
    // Recorded as an explicit zero rather than left unparsed: under BYOM the
    // SQL Server component of the bill really is nothing, and leaving the
    // fields at their NaN placeholder makes "customer-supplied licence" look
    // the same as "the trail did not say", which is the one distinction a BYOM
    // assertion needs.
    if (/\[License\] SQL Server: not billed by AWS/.test(line)) {
      result.license = {
        ...(result.license ?? emptyLicense()),
        sqlServerPerVCpuHourUSD: 0,
        sqlServerBillableVCpu: 0,
        sqlServerHourlyUSD: 0,
      };
      continue;
    }

    // [License] Combined license: $<c>/hr × 8760 hrs/year = $<yearly>/year ...
    m = line.match(
      /\[License\] Combined license:\s*\$\s*([\d.,]+)\/hr.*?=\s*\$\s*([\d.,]+)\/year/,
    );
    if (m) {
      result.license = {
        ...(result.license ?? emptyLicense()),
        combinedHourlyUSD: num(m[1]),
        licenseYearlyUSD: num(m[2]),
      };
      continue;
    }

    // [Storage Cost...] Total yearly storage cost: $<s>/year
    m = line.match(
      /\[Storage Cost[^\]]*\] Total yearly storage cost:\s*\$\s*([\d.,]+)\/year/,
    );
    if (m) {
      result.storageYearlyUSD = num(m[1]);
      continue;
    }

    // [Read Replica Cost] Total ... = $<r>/year
    if (line.startsWith('[Read Replica Cost]')) {
      const t = trailingTotal(line);
      if (t !== undefined) result.readReplicaYearlyUSD = t;
      continue;
    }

    // Scenario totals — match the leading bracket label, take the trailing total.
    if (/^\[On-Demand/.test(line)) {
      result.scenarios.onDemand = trailingTotal(line);
      continue;
    }
    if (/^\[RI 1yr Full Upfront/.test(line)) {
      result.scenarios.ri1yrFull = trailingTotal(line);
      continue;
    }
    if (/^\[RI 3yr Full Upfront/.test(line)) {
      result.scenarios.ri3yrFull = trailingTotal(line);
      continue;
    }
    if (/^\[RI 3yr Partial Upfront Recurring/.test(line)) {
      result.scenarios.ri3yrPartialRecurring = trailingTotal(line);
      continue;
    }
    if (/^\[RI 3yr Partial Upfront/.test(line)) {
      result.scenarios.ri3yrPartial = trailingTotal(line);
      continue;
    }
    if (/^\[Savings Plan 1yr No Upfront/.test(line)) {
      const spHourly = line.match(/\$\s*([\d.,]+)\/hr/);
      const total = trailingTotal(line);
      if (total !== undefined && spHourly) {
        result.savingsPlanHourlyUSD = num(spHourly[1]);
        result.scenarios.savingsPlan1yr = total;
      } else {
        // "Unavailable" / "No Database Savings Plan rate is published" variants.
        result.savingsPlanOmitted = true;
      }
      continue;
    }
  }

  return result;
}

function emptyLicense(): LicenseTrail {
  return {
    windowsPerVCpuHourUSD: NaN,
    windowsBillableVCpu: NaN,
    windowsHourlyUSD: NaN,
    sqlServerPerVCpuHourUSD: NaN,
    sqlServerBillableVCpu: NaN,
    sqlServerHourlyUSD: NaN,
    combinedHourlyUSD: NaN,
    licenseYearlyUSD: NaN,
  };
}
