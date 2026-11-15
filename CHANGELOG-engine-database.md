## <small>0.39.1 (2026-11-13)</small>

* fix(database): AF1's gate clears on a quiet or non-CDB Source, and a User Task can fail a wave (6003d89)

## 0.39.0 (2026-11-12)

* feat(database): a KMS key for the landing bucket, clearer SQL Server pages, and two IaC fixes (e549887)
* refactor(database): engine-neutral settings rules and task schemas, and show a failure once (2784740)
* refactor(database): put what only the migration needs in one stack that Clean up deletes (a8ad8d0)

## 0.38.0 (2026-11-12)

* feat(database): run SQL Server waves as a workflow, with a page for each step (3045197)

## 0.37.0 (2026-11-12)

* feat(database): check SQL Server sources and RDS targets, and back up the source (97ca41d)

## 0.36.0 (2026-11-12)

* feat(database): check SQL Server sources and RDS targets, and back up the source (0436768)
* refactor(database): split the execution task batch and roster from Oracle's steps (489eff6)

## 0.35.0 (2026-11-11)

* feat(database): set up SQL Server inventory, settings and IaC for native backup and restore (29593e2)

## <small>0.34.2 (2026-11-10)</small>

* fix(database): fix what the AWS end-to-end run of a mixed wave found in the generated IaC, CDC and v (fd3038a)

## <small>0.34.1 (2026-11-10)</small>

* fix(database): show the Reserved Instance & Savings Plan report chart as grouped bars (57fe3e4)

## 0.34.0 (2026-11-09)

* feat(database): decide complete, retry or exclude per database on wave User Tasks, and show each dat (248034e)

## 0.33.0 (2026-11-06)

* feat(database): add a per-wave roster that records which databases each... (72ba35b)

## 0.32.0 (2026-11-04)

* feat(database): run report prose and IaC agent on Bedrock via Strands SDK, drop kiro-cli (709c499)
* refactor(database): one DataPump spine for both Oracle execution paths, validated before the target  (55dd883)

## <small>0.31.7 (2026-10-21)</small>

* fix(database): poll public listPilets for engine readiness in e2e setup (6757c11)

## <small>0.31.6 (2026-10-19)</small>

* fix(database): define labor cost fields for Oracle so the review page renders them (4b6d916)

## <small>0.31.5 (2026-10-19)</small>

* fix(database): send DBC calculator requests in the cmdb shape (608c5bc)
* Feat/per db migration execution settings (cb435e6)
* chore(database): align with latest dbc calculator response shape (0bce354)

## <small>0.31.4 (2026-10-01)</small>

* fix(database): read DMS CDC lag by the task's resource ID (ffbc137)

## <small>0.31.3 (2026-09-29)</small>

* fix(database): parse quoted collector CSV fields and exclude Oracle-maintained schemas (aedef2c)

## <small>0.31.2 (2026-09-25)</small>

* fix(database): check the export user's grants before the Export and document what each step needs (7525d9a)

## <small>0.31.1 (2026-09-24)</small>

* fix(infra): prefix ALB-DNS publicBaseUrl with https:// (fixes blank engine task pages) (184c393)

## 0.31.0 (2026-09-23)

* fix(database): keep DBC response bodies out of errors and add labor cost translations (ba7de13)
* feat(database): surface source/target labor cost from the DBC calculator on AWS deployments (98a2e37)

## <small>0.30.3 (2026-09-15)</small>

* fix(frontend): workflows and workflow details pages (fb87006)

## <small>0.30.2 (2026-09-14)</small>

* fix(frontend): nav label, Settings copy and details pane (99267a8)

## <small>0.30.1 (2026-09-14)</small>

* fix(database): make the no-confirmation assertion real and align the status branch (0bd75f5)
* fix(database): re-assess the rows a user corrected instead of excluding them (4473df9)

## 0.30.0 (2026-09-11)

* feat(database): leave a chart out of the report when it has one data point (0e2ae8a)
* feat(database): rename Accept assessment to Finalize assessment and scroll to top (1fcf00d)
* fix(database): show a spinner, not a fake progress bar, while the report generates (f7d7a08)
* test(database): cover the edit-migration flow end to end (dfb7108)
* test(database): don't orphan the submit wait when a task submit never fires (101e303)
* test(database): wait for task submits instead of losing them to navigation (abd6fa8)

## 0.29.0 (2026-09-08)

* feat(frontend): pick a phase from a dropdown and name it in the heading (99bd712)
* feat(frontend): rename the migration Workflow tab to Phases and give it a task timeline (be949b9)

## 0.28.0 (2026-09-08)

* feat(frontend): keep the version dropdown and name the latest version (adabe60)
* fix(database): follow the create-migration page's renamed submit button (a2abbb6)

## 0.27.0 (2026-09-07)

* fix(database): answer the re-assess confirmation in the Oracle e2e spec (e273f36)
* fix(database): sentence-case the recommended-migration task, page and report (9dac583), closes #10
* fix(database): wait for the re-assess confirmation instead of probing it (0629b39)
* feat(database): title the report section and keep the title in exports (422e580)

## <small>0.26.1 (2026-09-04)</small>

* fix(database): let MAT assume the migration executor role and scope its name per project (6ceb7e1)

## 0.26.0 (2026-09-03)

* fix(database): put the resolve-issues subtitle on the right table (589696c)
* fix(database): sentence-case the "Review assessment issues" task name (fb4f754), closes #10
* feat(database): exclude incomplete assessments before re-assessing (377117f)
* refactor(database): flatten the "Other assessment results" container (2f4fb3c)

## 0.25.0 (2026-09-03)

* feat: contextual help behind an info icon on each inventory tab (59e41b5)
* feat(database): drop the migration id from the discovery page subtitle (94a93dd)
* feat(database): offer only the workflow's own database type to the collector (b97e69c)
* feat(database): show a blank slate until there is inventory to tabulate (98f3194)
* feat(database): tighten the discovery empty-state copy (fbb665d)
* feat(database): title the discovery page "Discover Inventory" (b8e675d)

## <small>0.24.1 (2026-09-02)</small>

* fix(database): match the migration Workflow tab by leading name in e2e (ab48d78)

## 0.24.0 (2026-08-28)

* feat(database): add the Oracle to RDS for Oracle migration path (DataPump + DMS CDC) (aee5484)

## 0.23.0 (2026-08-28)

* feat(frontend): move the workflow diagram to a Workflow tab on migration details (6685c45)
* feat(frontend): show every workflow instance on the migration Workflow tab (7ddd5b0)
* docs(database): point engine-config comments at the new Settings tab (999d39d)
* chore: linting issue fix (433eff3)

## 0.22.0 (2026-08-26)

* fix(database): confirm before skipping report generation on accept (a74c939)
* fix(database): keep RI/Savings Plan report section for mixed fleets (88e327a)
* fix(database): persist assumed questionnaire defaults so they display in the UI (db03de9)
* feat(database): prefill inventory upload comment on first upload (76eef28)

## 0.21.0 (2026-08-25)

* feat(database-engine): deterministic recommendation-summary report with AI prose (b4018ad)
* feat(database-engine): embed pie/bar/line charts in the recommendation summary (18d9d0b)
* feat(database-engine): export recommendation summary as PDF or Markdown (b74ebf7)
* feat(database-engine): revise recommendation summary report per review feedback (69f628e)
* test(database-engine): fix stale report-title assertion (b4fa76c)

## <small>0.20.3 (2026-08-24)</small>

* fix(database): memory sizing formula (3239d83)

## <small>0.20.2 (2026-08-20)</small>

* fix: integ test failures (32c291f)

## <small>0.20.1 (2026-08-19)</small>

* fix: reassess occasionally approves instead of reassessing in database engine review (b462f5b)

## 0.20.0 (2026-08-18)

* fix(database): give the storage-type decision an API-sourced minimum (d4a7dba)
* fix(database): source RDS storage minimums from the API, drop MIN_VOLUME_GIB (7492ac3)
* feat(database): add title and step descriptions to the DB collector (62e512f)

## <small>0.19.1 (2026-08-18)</small>

* fix(database): import collected records when finishing the DB collector (95e8672)

## 0.19.0 (2026-08-17)

* fix(database-engine): neutralize CSV formula injection in assessment export (77044fe)
* feat(database-engine): export assessment results to CSV (cfe55ea)

## <small>0.18.2 (2026-08-17)</small>

* fix(database-pilet): format Savings Plan cost as money in assessment results (386273a)

## <small>0.18.1 (2026-08-14)</small>

* fix(database): enforce RDS minimum allocated storage per storage type (5cd1d65)

## 0.18.0 (2026-08-14)

* feat(platform): per-migration engine dashboards (5dd9078)

## 0.17.0 (2026-08-13)

* feat(database): per-workflow inventory templates, columns, tooltips & field docs (ac6b9d4)
* test(database): pin e2e workflow option to the versioned engine workflow (9005e81)

## 0.16.0 (2026-08-10)

* fix(database): memoize pricing-calculator config client instead of wrapping useMemo in useRef (082a3db)
* feat(database): gate AWS Pricing Calculator UI behind an engine setting (3375769)

## 0.15.0 (2026-08-07)

* feat(platform): add generic engine configuration framework (d05716e)

## <small>0.14.4 (2026-08-06)</small>

* fix(database): stop e2e runs leaking migrations on the test instance (80cb1f7)

## <small>0.14.3 (2026-08-06)</small>

* fix(database): fix e2e assessment-outcome detection race (Oracle flake/timeout) (8310dc3), closes #2

## <small>0.14.2 (2026-08-06)</small>

* fix(database): pin e2e browser locale so the SPA mounts on CI runners (a45868d), closes #root
* test(database): diagnose CI e2e SPA-not-mounting; poll engine-ready in place (ae98bff), closes #root #root #root

## <small>0.14.1 (2026-08-05)</small>

* test(database): add Playwright e2e suite for assessment workflows (c1695f8)
* test(database): add script to cancel+delete e2e-* migrations on an instance (19fec48)
* test(database): capture screenshot + HTML on e2e global-setup failures (0ff6234)
* test(database): clean up passing e2e migrations; record failing ones (717dcef)
* test(database): harden e2e create + post-reassess waits for deployed runs (6186825)
* fix(database): make deployed e2e login + engine-ready gate reliable in CI (b0faa83)
* ci(database): publish e2e Slack notifications via AWS SDK, not the aws CLI (e680ed1)
* ci(database): run database-engine e2e against deployed instance after deploy (1befa3c)
* ci(database): send Slack notifications for post-deploy e2e outcome (74d8c81)

## 0.14.0 (2026-08-03)

* feat: integrate sql server wizard (292951c)

## <small>0.13.2 (2026-08-03)</small>

* fix(database): source HA topology no longer forces Enterprise edition (972feb4)

## <small>0.13.1 (2026-08-03)</small>

* fix(database): grant savingsplans IAM perm and surface SP-load failures (4f5add8)

## 0.13.0 (2026-08-03)

* feat(database): add AWS Pricing Calculator prefill link to assessment results (f235d52)

## <small>0.12.5 (2026-07-30)</small>

* fix(database): route unsupported RDS Custom SQL Server version to a specialist (84bce2a)

## <small>0.12.4 (2026-07-30)</small>

* fix(database): size SQL Server RDS Custom edge cases (e420658), closes hi#IOPS

## <small>0.12.3 (2026-07-30)</small>

* fix(database): price SQL Server 2025 Developer Edition from its own SKUs (52194b5)

## <small>0.12.2 (2026-07-30)</small>

* fix: clearer actions at assessment end; filter by name not working; get full list of migrations (0b0909a)

## <small>0.12.1 (2026-07-29)</small>

* fix(database): correct SQL Server Developer Edition instance classes (a209b00)

## 0.12.0 (2026-07-29)

* refactor(database): address MR 313 review feedback (2b942ef)
* feat(database): factor read replicas into cost and recommendations (c6a665b)
* chore: refactor dashboard code to support entities beyond just resources (639b491)

## <small>0.11.4 (2026-07-27)</small>

* fix(database): memory-priority sizing fallback for SQL Server (542d698)

## <small>0.11.3 (2026-07-23)</small>

* fix: fix up minor compiling issues (9b64cbf)

## <small>0.11.2 (2026-07-23)</small>

* fix: correct license header placement in downgrade-decision.ts (0fa67a2)

## <small>0.11.1 (2026-07-23)</small>

* fix(database): credential resilience under mass assessment (6329dc1)

## 0.11.0 (2026-07-21)

* feat(database): Target AWS Region dropdown with opt-in awareness (3766e43)
* feat(engine-database): raise SQL Server gp3 storage limits & enforce IOPS/GiB ratio (ab4b8e8)
* fix(engine-database): price SQL Server from the recommended edition, not the source (5b4b228)

## 0.10.0 (2026-07-21)

* feat(engine-database): add RDS Database Savings Plan cost scenario (cfdfeb7)

## <small>0.9.1 (2026-07-20)</small>

* fix(database): correct SQL Server edition downgrade for 2019+ and enterprise features (TC-044) (2c82788)
* fix(database): Developer Edition constraints, pricing & NON-PROD environment recommendation (f2bd6d7)
* fix(database): review all failed assessments in one task (ffc955e)

## 0.9.0 (2026-07-20)

* feat: support different source DBs in database engine execution steps (9f9a354)
* feat(frontend): engine management UX improvements (914b0f0)

## <small>0.8.3 (2026-07-20)</small>

* fix: pass custom engine correctly when evaluating instance types for RDS custom (f123042)
* fix: plumbing for minimalCutoverDowntimeRequired (440a653)

## <small>0.8.2 (2026-07-16)</small>

* fix(engine-database): price RDS Custom for SQL Server from dedicated Custom SKUs (270400c)

## <small>0.8.1 (2026-07-15)</small>

* fix(database): use BYOM license model for RDS Custom SQL Server (ffbf798)

## 0.8.0 (2026-07-13)

* feat: emit default dimensions, dashboard from database engine, render default dashboards (9be5753)
* feat: emit inventory from database engine and store in resource registry (8f89afa)
* feat: progress on building interactive chart builder (0f03e3e)
* feat: rename fill to mode for clarity purposes, support multi dimension group bys (06b1e32)
* feat: support cloudwatch-style time ranges in metrics/dashboards; (c82fa32)
* chore: cleanup of code for data modelling (22b91ff)
* docs: added style hook and reviewed localised files (f3d201d)
* ci: run full nx build on MRs to gate lint, tests and synth (f58e5d7)
* test(database): add assessment/cost unit tests, fix flaky tests, run tests on build (6241641)

## <small>0.7.5 (2026-07-06)</small>

* fix(database): add oracle 21+ CDB engine variant to IaC generation (2a52aef)

## <small>0.7.4 (2026-07-06)</small>

* fix(database): don't double SQL Server license cost for Multi-AZ (e9a113b)

## <small>0.7.3 (2026-07-03)</small>

* fix(database-engine): include gp3 Multi-AZ additional-IOPS in storage cost (8831a4d)

## <small>0.7.2 (2026-07-02)</small>

* fix: fix up build and deploy issues from clean cloned code (45f9afb)

## <small>0.7.1 (2026-07-01)</small>

* fix(database): resolve RDS vCPU/memory per database engine (b72b53f)

## 0.7.0 (2026-06-30)

* feat(database): unbundled SQL Server license cost + single-tier gp3 baseline (c936918)

## 0.6.0 (2026-06-29)

* feat(database): include support for sql server web and dev editions (b11a05b)

## <small>0.5.2 (2026-06-24)</small>

* fix(database): handle usage metrics with 0 values and io2 storage type (0d75cc1)

## <small>0.5.1 (2026-06-24)</small>

* fix(database): licence model for sql server (74b57dd)
* chore: add required mcp headers (5e64371)

## 0.5.0 (2026-06-24)

* feat(database): add jwt middleware to engine api (bef806e)

## 0.4.0 (2026-06-19)

* feat(database): add sql server enterprise level feature list (bc67405)
* chore(database): align sql server target selection with latest decision flow (0df7dad)

## 0.3.0 (2026-06-16)

* test(database): generate expected lever keys from RECOMMENDATION_OVERRIDE_KEYS (bcb7c3b)
* refactor(database): derive recommendation field lists to avoid drift (6bda2a1)
* feat(database): manual recommendation overrides in re-assessment (a97bba7)
* chore: add nx-plugin licence generator; generate licence headers for all files (e1164ec)

## <small>0.2.4 (2026-06-12)</small>

* fix(security): address semgrep findings from branch probe scan (040f4df)
* fix(security): clear remaining low/moderate audit findings (c923bd7)

## <small>0.2.3 (2026-06-12)</small>

* fix(database): support rds only instance families in sizing workflow (d3541b1)

## <small>0.2.2 (2026-06-11)</small>

* style: formatting autofixes from pnpm lint (174c01a)
* fix(security): upgrade dependencies with critical/high severity CVEs (5af8e6a), closes package.json#pnpm

## <small>0.2.1 (2026-06-10)</small>

* fix(database): address the review comments of potential issues (4aad0ff)

## 0.2.0 (2026-06-10)

* feat(database): Implement specific UI for Oracle and SQL Server (4269e7d)

## <small>0.1.7 (2026-06-08)</small>

* fix(database): engine name mapping for oracle 21 (a862ceb)

## <small>0.1.6 (2026-06-05)</small>

* fix(database): align sql server input with latest csv structure, fix version... (cad7a61)

## <small>0.1.5 (2026-06-05)</small>

* fix(database): clearer error message for invalid region (8d88f14)

## <small>0.1.4 (2026-06-05)</small>

* fix: generate IAC for extra volumes if required storage > 64tb (a29bbcf)

## <small>0.1.3 (2026-06-04)</small>

* fix(database): xtts migration decision workflow (de386ad)

## <small>0.1.2 (2026-06-04)</small>

* fix: correct units for CPU usage in agent report, proper guard for DBs that exceed 256tb limit (b8ada63)
* refactor(database): share the optimise for license logic between oracle and sql server assessment (7bdadd6)

## <small>0.1.1 (2026-06-03)</small>

* fix(database): correct migration decision logic for minimal cutover downtime (9d2b342)
