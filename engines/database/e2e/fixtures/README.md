# E2E test-data fixtures

These multi-row inventory CSVs are the data the browser specs upload. Each **row
is a distinct database/server** tuned to exercise a different assessment branch,
while the CSV header stays identical to the real inventory schema so the upload
parser accepts it unchanged.

They are **generated** from the sample inventory files in [`base/`](./base) by
[`generate.mjs`](./generate.mjs):

| Fixture                   | Base file                             | Rows |
| ------------------------- | ------------------------------------- | ---- |
| `oracle-scenarios.csv`    | `design-docs/example-inventory-2.csv` | 8    |
| `sqlserver-scenarios.csv` | `design-docs/TC059.csv`               | 7    |

Regenerate after editing the generator:

```bash
cd engines/database/e2e && node fixtures/generate.mjs
```

Region is pinned **per engine**: Oracle rows use **`us-west-2`** and SQL Server
rows use **`us-east-1`**. Oracle EE orderable DB instance options are
region/account-specific — this account has none in us-east-1 but does in
us-west-2, so Oracle sizing only succeeds there. SQL Server works in us-east-1,
where its golden pricing values are pinned. (Set in `generate.mjs` via
`ORACLE_REGION` / `SQLSERVER_REGION`.)

## Oracle rows (`oracle-scenarios.csv`)

| dbIdentifier   | Scenario / branch exercised                                                          |
| -------------- | ------------------------------------------------------------------------------------ |
| `HAPPY/PDB1`   | Happy path: EE within RDS capacity, Single-AZ, small gp3 tier, BYOL                  |
| `MULTIAZ/PDB1` | Multi-AZ (`requireMultiAZ=Y`): compute ×2, Multi-AZ storage rate                     |
| `RACEXA/PDB1`  | RAC + RDS-unsupported feature → target `ec2` → **fails to Review Assessment Issues** |
| `BIGVOL/PDB1`  | Storage ≥ 200 GiB → Oracle 12000/500 gp3 baseline tier                               |
| `HIGHIO/PDB1`  | High provisioned IOPS → `io2` storage type                                           |
| `DOWNGR/PDB1`  | License-included + small instance + no EE-only feature → EE→SE downgrade             |
| `REPLICA/PDB1` | `isReadReplicaRequired=Y` → read-replica cost folds into every scenario              |
| `UPGRADE/PDB1` | Source 18c (< 19) but compatible → version upgrade to 19                             |

## SQL Server rows (`sqlserver-scenarios.csv`)

| Server Name      | Scenario / branch exercised                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------- |
| `SQL-HAPPY-01`   | Happy path: Standard 2019 (v15), RDS-compatible → RDS, single-tier gp3                                        |
| `SQL-BYOM-01`    | `SQL-HAPPY-01` + Software Assurance → RDS **BYOM**; the pair is the controlled comparison `byom.spec.ts` uses |
| `SQL-DEV-01`     | Non-prod → Developer Edition                                                                                  |
| `SQL-MULTIAZ-01` | Multi-AZ: compute ×2 + Multi-AZ storage; unbundled SQL license billed once                                    |
| `SQL-SMALL-01`   | 2 vCPU → exercises the SQL Server 4-vCPU license floor                                                        |
| `SQL-ENT-01`     | Enterprise features + upgrade planned → stays Enterprise Edition                                              |
| `SQL-CUSTOM-01`  | OS-level access + software assurance, RDS-Custom-compatible → platform `rds-custom`, license model `byom`     |

A collector export may have no questionnaire columns, so the generator appends the
recognised optional headers (`targetAWSRegion`, `Environment`, `requireMultiAZ`,
`softwareAssuranceAvailable`, `osLevelAccessRequired`, `systemAccessRequired`,
`minimalCutoverDowntimeRequired`, `allTableHavePK`, `isReadReplicaRequired`).

> Both generated files were validated to parse with **zero errors** against the
> engine's real `parseInventoryCsv` (Oracle + SQL Server Zod schemas).
