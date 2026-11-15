## <small>0.45.1 (2026-11-13)</small>

* fix(database): AF1's gate clears on a quiet or non-CDB Source, and a User Task can fail a wave (6003d89)
* chore(release): engine-database v0.38.0 (c77663f)
* chore(release): engine-database v0.39.0 (76a7290)

## 0.45.0 (2026-11-12)

* feat(database): run SQL Server waves as a workflow, with a page for each step (3045197)
* chore(release): engine-database v0.35.0 (4871c58)
* chore(release): engine-database v0.36.0 (b1fbd51)
* chore(release): engine-database v0.37.0 (22ced79)
* refactor(database): split the execution task batch and roster from Oracle's steps (489eff6)

## 0.44.0 (2026-11-11)

* feat(database): set up SQL Server inventory, settings and IaC for native backup and restore (29593e2)
* docs: review security and quota docs (5539a84)
* chore(release): engine-database v0.34.2 (b0fd413)

## <small>0.43.2 (2026-11-10)</small>

* fix(database): fix what the AWS end-to-end run of a mixed wave found in the generated IaC, CDC and v (fd3038a)
* chore(release): engine-database v0.34.1 (4ce3f27)

## <small>0.43.1 (2026-11-10)</small>

* fix(frontend): show bpmn.io watermark on every rendered BPMN diagram (7df0237)
* chore(release): engine-database v0.34.0 (330e9ac)

## 0.43.0 (2026-11-09)

* feat(database): decide complete, retry or exclude per database on wave User Tasks, and show each dat (248034e)
* chore(release): engine-database v0.33.0 (06e9b01)

## 0.42.0 (2026-11-06)

* feat(database): add a per-wave roster that records which databases each... (72ba35b)
* chore(release): engine-database v0.32.0 (91f2349)

## 0.41.0 (2026-11-04)

* feat(database): run report prose and IaC agent on Bedrock via Strands SDK, drop kiro-cli (709c499)

## <small>0.40.2 (2026-11-04)</small>

* fix(platform): reach engines through local Traefik, and stop concurrent... (b7bbf6e)

## <small>0.40.1 (2026-10-30)</small>

* fix(platform): stop the denial log filling with phantom migration ids (99b8aee)
* Improve access control UI text (e33afb4)
* docs: add security and quotas docs (68cc3c7)
* refactor(database): one DataPump spine for both Oracle execution paths, validated before the target  (55dd883)
* chore(agent): defaults to strands agent with sonnet 4.5 (666d9b7)
* chore(release): engine-database v0.31.7 (22ae817)

## 0.40.0 (2026-10-21)

* feat(agents): replace Claude Agent SDK with Strands Agents SDK (73fae87)
* chore(release): engine-database v0.31.5 (579f0a2)
* chore(release): engine-database v0.31.6 (a33e938)

## 0.39.0 (2026-10-14)

* feat(agents): add Claude Code chat agent for Bedrock-hosted LLMs (c53fa58)
* docs: updates to architecture and deployment pages (5244298)

## 0.38.0 (2026-10-08)

* feat: role-based access control (c3a9399)
* docs: updates to discover inventory (e2f8f5a)

## <small>0.37.2 (2026-10-05)</small>

* fix(frontend): keep the user on the plan-waves page after saving (f561fae)
* fix(frontend): keep the wave-plan draft in sync with late assessment data (edb6ec4)
* fix(frontend): replace Cancel with a Migration overview action on plan waves (24e3287)
* docs: added new migration steps (43ca0c8)
* chore(database): align with latest dbc calculator response shape (0bce354)
* chore(release): engine-database v0.31.1 (ef360ef)
* chore(release): engine-database v0.31.2 (a6c3e54)
* chore(release): engine-database v0.31.3 (80574ef)
* chore(release): engine-database v0.31.4 (97b8f6d)

## <small>0.37.1 (2026-09-24)</small>

* fix(infra): prefix ALB-DNS publicBaseUrl with https:// (fixes blank engine task pages) (184c393)
* chore(release): engine-database v0.31.0 (29692fd)

## 0.37.0 (2026-09-23)

* feat(database): surface source/target labor cost from the DBC calculator on AWS deployments (98a2e37)
* docs: add access control design docs (19f2a89)
* docs: updates from UI changes (5dbab31)
* chore(release): engine-database v0.30.3 (432e029)

## <small>0.36.2 (2026-09-15)</small>

* fix(frontend): workflows and workflow details pages (fb87006)
* chore(release): engine-database v0.30.2 (ac9b7c1)

## <small>0.36.1 (2026-09-14)</small>

* fix(frontend): nav label, Settings copy and details pane (99267a8)

## 0.36.0 (2026-09-14)

* feat(platform): restrict migrations to their creator (b109ae5)
* chore(release): engine-database v0.30.0 (25a59d0)
* chore(release): engine-database v0.30.1 (c1ea1df)

## 0.35.0 (2026-09-11)

* test(frontend): repair the table-page tests so they exercise the real UI (53a1b2c)
* feat(platform): edit a migration's name, description and tags (bd6b617)
* fix(frontend): put the API key hint under its label like every other field (0a3f733)
* fix(frontend): reword the edit-tags hint to say what is editable (d75912a)
* fix(frontend): say "All tasks completed" when a migration has no open tasks (f29b9ac)
* chore(release): engine-database v0.29.0 (2816148)

## 0.34.0 (2026-09-08)

* feat(frontend): pick a phase from a dropdown and name it in the heading (99bd712)
* feat(frontend): rename the migration Workflow tab to Phases and give it a task timeline (be949b9)
* refactor(frontend): share one task-status presentation instead of four copies (a55d16a)
* chore(release): engine-database v0.28.0 (982e7b1)

## 0.33.0 (2026-09-08)

* feat(frontend): keep the version dropdown and name the latest version (adabe60)
* feat(frontend): restructure the create-migration page (366d4f7)
* chore(release): engine-database v0.27.0 (4add716)

## 0.32.0 (2026-09-07)

* feat(frontend): size the My Tasks migration name as the group heading (4880b04)
* fix(database): sentence-case the recommended-migration task, page and report (9dac583), closes #10
* chore(release): engine-database v0.26.1 (d0e6b5f)

## <small>0.31.1 (2026-09-04)</small>

* fix(database): let MAT assume the migration executor role and scope its name per project (6ceb7e1)
* chore(release): engine-database v0.25.0 (787793c)
* chore(release): engine-database v0.26.0 (d0a720a)

## 0.31.0 (2026-09-03)

* feat: contextual help behind an info icon on each inventory tab (59e41b5)
* feat(frontend): breadcrumb an open task against its migration (00c039e)
* feat(frontend): show the migration's description under the task heading (9f225b7)
* chore(release): engine-database v0.24.1 (f34745d)
* Refine the migration details page UI (aaba623)

## 0.30.0 (2026-09-02)

* feat(frontend): drop Engine and Task Definition from the My Tasks search (20f2671)
* feat(frontend): group My Tasks by migration in a collapsible table (ee65dd9)
* feat(frontend): title the tasks page "My Tasks" (f60760d)

## 0.29.0 (2026-09-01)

* feat(frontend): add info icons to the Migrations tab titles (c59eec5)
* feat(frontend): move the Migrations "New" button onto the page header (7030b55)
* fix(frontend): make the migrations table sort (7cf8f7e)
* fix(frontend): name Migrations overview counters after their real status (2152c17)
* refactor(frontend): name the first Migrations tab "Overview" (a0a6b6e)
* chore(release): engine-database v0.24.0 (b4891f3)

## 0.28.0 (2026-08-28)

* feat(database): add the Oracle to RDS for Oracle migration path (DataPump + DMS CDC) (aee5484)
* chore(release): engine-database v0.23.0 (e09e368)

## 0.27.0 (2026-08-28)

* feat(frontend): move the workflow diagram to a Workflow tab on migration details (6685c45)
* feat(frontend): show every workflow instance on the migration Workflow tab (7ddd5b0)

## 0.26.0 (2026-08-27)

* feat(frontend): move engine configuration to a Settings tab on engine details (a6be118)
* feat(frontend): rename the System Admin nav item and page heading to System (ba8bead)
* chore: linting issue fix (433eff3)
* chore(release): engine-database v0.20.3 (7f03c06)
* chore(release): engine-database v0.21.0 (c7a26db)
* chore(release): engine-database v0.22.0 (b9d069b)

## 0.25.0 (2026-08-24)

* feat: switch resource tags api from set to add/remove; add extra metric unit tests (9faf7ea)
* chore(release): engine-database v0.20.2 (f78439d)

## <small>0.24.1 (2026-08-20)</small>

* fix: integ test failures (32c291f)

## 0.24.0 (2026-08-20)

* feat: add support for migrating the resource registry schema when schema is modified (7de74eb)
* chore(release): engine-database v0.20.1 (85db4e9)

## <small>0.23.1 (2026-08-19)</small>

* fix: reassess occasionally approves instead of reassessing in database engine review (b462f5b)
* chore(release): engine-database v0.18.2 (0ba4df6)
* chore(release): engine-database v0.19.0 (03a803d)
* chore(release): engine-database v0.19.1 (879827a)
* chore(release): engine-database v0.20.0 (283072a)

## 0.23.0 (2026-08-17)

* feat: apply custom dashboards to migrations; fix: reosurce tags modal not having latest state (ae35dc9)

## <small>0.22.1 (2026-08-14)</small>

* perf(platform): fix leaked task poll loops and serial task-store reads (d8d6656)
* chore(release): engine-database v0.18.1 (d957195)

## 0.22.0 (2026-08-14)

* feat(platform): resource tag editor on the migration page (e7fd8bb)
* chore(release): engine-database v0.18.0 (762f294)

## 0.21.0 (2026-08-14)

* feat(platform): per-migration engine dashboards (5dd9078)
* chore(release): engine-database v0.17.0 (e593223)

## 0.20.0 (2026-08-13)

* feat(database): per-workflow inventory templates, columns, tooltips & field docs (ac6b9d4)

## <small>0.19.2 (2026-08-12)</small>

* fix(frontend): polish UI copy, alignment and i18n gaps found in bug bash (62d50db)

## <small>0.19.1 (2026-08-12)</small>

* fix(platform): make agent links to migration notes resolve (920e4f5)
* chore(release): engine-database v0.15.0 (c9f4a4a)
* chore(release): engine-database v0.16.0 (f1abe86)

## 0.19.0 (2026-08-07)

* feat(platform): add generic engine configuration framework (d05716e)

## 0.18.0 (2026-08-07)

* feat: add logout (e243e16)
* chore(release): engine-database v0.14.4 (61f1194)

## <small>0.17.9 (2026-08-06)</small>

* fix(database): stop e2e runs leaking migrations on the test instance (80cb1f7)
* chore(release): engine-database v0.14.2 (f09aacc)
* chore(release): engine-database v0.14.3 (5d3324f)

## <small>0.17.8 (2026-08-06)</small>

* fix(backend): key engine data volume by image repo so task state survives version changes (783319c)

## <small>0.17.7 (2026-08-06)</small>

* fix: second try to fix race condition during auto navigation of tasks (bb3d87b)
* chore(release): engine-database v0.14.1 (05190b4)
* test(database): capture screenshot + HTML on e2e global-setup failures (0ff6234)

## <small>0.17.6 (2026-08-05)</small>

* fix: engine version discovery — page through ECR and stop deploy-managed engines pinning to stale bu (c965e8f)
* ci(database): publish e2e Slack notifications via AWS SDK, not the aws CLI (e680ed1)

## <small>0.17.5 (2026-08-04)</small>

* fix: race condition where auto-navigation would stop prematurely (51c8220)
* ci(database): run database-engine e2e against deployed instance after deploy (1befa3c)
* ci(database): send Slack notifications for post-deploy e2e outcome (74d8c81)

## <small>0.17.4 (2026-08-04)</small>

* fix: better conditional task detection in task board (430c12f)
* chore(pipeline): update build pipeline to skip sematic release rebuild (07772bf)
* chore(release): engine-database v0.13.1 (a563d6b)
* chore(release): engine-database v0.13.2 (1653a14)
* chore(release): engine-database v0.14.0 (6da66c3)

## <small>0.17.3 (2026-08-03)</small>

* fix(database): grant savingsplans IAM perm and surface SP-load failures (4f5add8)

## <small>0.17.2 (2026-08-03)</small>

* fix: updated UI language (1115d8a)
* chore(release): engine-database v0.13.0 (2e4c48b)

## <small>0.17.1 (2026-07-31)</small>

* fix(backend): authenticate ECR image pulls (630205f)

## 0.17.0 (2026-07-31)

* feat(ci): opt the CI-deployed environment into EFS data storage (afcfe08)

## <small>0.16.4 (2026-07-31)</small>

* fix(infra): fix deploy outage - maintenance page by default, opt-in zero-downtime EFS (3209879)

## <small>0.16.3 (2026-07-31)</small>

* fix(backend): separate app router and mcp router (419df5e)
* chore(kiro-agent): update to latest kiro-cli (865c3fe)
* chore(release): engine-database v0.12.5 (7eb50bc)

## <small>0.16.2 (2026-07-30)</small>

* fix: correctly set execution status to failed if execution in failed state (4d28c9a)
* chore(release): engine-database v0.12.4 (a644e02)

## <small>0.16.1 (2026-07-30)</small>

* fix(platform): resolve engine callback host in traefik-process proxy mode (f7f4e63)

## 0.16.0 (2026-07-30)

* feat(platform): add in-process proxy mode (a293e2f)
* chore(release): engine-database v0.12.2 (1bcbe9b)
* chore(release): engine-database v0.12.3 (d12113c)

## 0.15.0 (2026-07-30)

* feat: split cancelled migrations in migration overview to own metric (e0cbb11)
* fix: clearer actions at assessment end; filter by name not working; get full list of migrations (0b0909a)
* chore(release): engine-database v0.12.0 (b631dde)
* chore(release): engine-database v0.12.1 (54aeb9d)

## <small>0.14.2 (2026-07-28)</small>

* fix: use listMigrations in migrations page; cascade migration delete to include child executions (3a6f226)
* chore: refactor dashboard code to support entities beyond just resources (639b491)
* chore(release): engine-database v0.11.4 (9051d24)

## <small>0.14.1 (2026-07-27)</small>

* fix: enable RDS Database Savings Plan rate lookup in engine cost estimation (95a86ea)

## 0.14.0 (2026-07-24)

* feat: add quick filter button for migration statuses on migration page (ea4d3ea)
* fix(frontend): scope Mosaic CSS to the schema viewer so it stops leaking (d00416d)

## 0.13.0 (2026-07-24)

* feat: task board ux improvements (637e1a3)
* chore(release): engine-core v0.2.1 (4821608)
* chore(release): engine-database v0.11.3 (e56cf05)

## <small>0.12.1 (2026-07-23)</small>

* fix: fix up minor compiling issues (9b64cbf)

## 0.12.0 (2026-07-23)

* [docs] added content for admin section (c2e3bbf)
* feat: modify task board to more clearly highlight required tasks (0d75cd5)
* feat: workflow management UX (versions display, multi-select delete, download dropdown, Advanced sch (3d68884)
* feat(frontend): render agent chat responses as markdown (4d934d7)
* fix: set default version of migraiton to latest during create (b66c756)
* fix: standarise terminology around new/start migration as just create/create migration (3de39da)
* chore(release): engine-database v0.11.2 (705ac75)

## <small>0.11.1 (2026-07-23)</small>

* fix: wrap engine tab contents in container, move dashboard into tabs (711a6cf)
* chore(release): engine-database v0.11.1 (9e24cb6)

## 0.11.0 (2026-07-23)

* fix: highlight current active section in side nav (07d8963)
* feat: set migrations page to use tabs, remove pending tasks table (07d51e4)
* chore(release): engine-database v0.10.0 (187dc3e)
* chore(release): engine-database v0.11.0 (2eee596)
* chore(release): engine-database v0.9.1 (43acc85)

## <small>0.10.1 (2026-07-20)</small>

* fix(database): Developer Edition constraints, pricing & NON-PROD environment recommendation (f2bd6d7)

## 0.10.0 (2026-07-20)

* feat: resolve breadcrumb id segments to names across all routes (b1f3ead)
* chore(release): engine-core v0.2.0 (5b4e7ab)
* chore(release): engine-database v0.9.0 (d9b9dd5)

## 0.9.0 (2026-07-20)

* refactor: remove Python Strands chat agent (bbee8b3)
* feat(frontend): engine management UX improvements (914b0f0)
* chore(release): engine-database v0.8.3 (57a0985)

## 0.8.0 (2026-07-20)

* feat: custom dashboard support (34ad360)
* chore(release): engine-database v0.8.1 (611f9be)
* chore(release): engine-database v0.8.2 (909117f)

## <small>0.7.1 (2026-07-13)</small>

* fix: bump infra package to use node 20 for bettersqlite compatiability (2052b00)
* fix: deployment issues introduced by data modelling (af0915e)
* fix: pilet base url for raw alb (b0bcbfa)
* chore(release): engine-database v0.8.0 (0776cf0)

## 0.7.0 (2026-07-13)

* feat: emit default dimensions, dashboard from database engine, render default dashboards (9be5753)
* feat: emit inventory from database engine and store in resource registry (8f89afa)
* feat: make dashboard components resizable and movable (c952017)
* feat: progress on building interactive chart builder (0f03e3e)
* feat: rename fill to mode for clarity purposes, support multi dimension group bys (06b1e32)
* feat: retrieve resources from mat backend; temp view of resources in frontend (ee5b1c2)
* feat: storage of platform-level resource registry (4eacc56)
* feat: support cloudwatch-style time ranges in metrics/dashboards; (c82fa32)
* feat: support single current state widgets with temp metrics page in frontend (7a76d3c)
* feat: support time series in metrics (359da16)
* feat: support user tags in metrics; fix: cases where date range didn't render correctly (e0ed982)
* feat: temporary dashboard view (ad30e83)
* feat: update engine spec and nx plugin engine generator for data modelling requirements (a16b08e)
* fix: add guard around data modelling bucket interpolation sql statement (034bef0)
* chore: cleanup of code for data modelling (22b91ff)
* chore: refactor metric viewer to use json as source of truth (0deae8c)
* chore: unit tests for resource ingestion (3048bb8)
* docs: added style hook and reviewed localised files (f3d201d)
* ci: run full nx build on MRs to gate lint, tests and synth (f58e5d7)

## 0.6.0 (2026-07-07)

* fix(kiro-agent): honour chat-agent profile instead of trusting all tools (785e75b)
* fix(kiro-agent): reset ACP init promise on handshake failure (ada90fc)
* fix(kiro-agent): use musl kiro-cli build to fix docker image build (195427a)
* feat(kiro-agent): use acp instead of brittle stdio cli wrapper (93e1cab)
* docs: updates to internal guide (1cd5c4b)
* chore: fix slingshot security findings (e605469)
* chore(infra): extend ALB Cognito session timeout from 5 minutes to 7 days (1808108)
* chore(release): engine-database v0.7.3 (e912715)
* chore(release): engine-database v0.7.4 (18780a5)
* chore(release): engine-database v0.7.5 (db4b17e)
* refactor(frontend): render BPMN palette icons as JSX instead of dangerouslySetInnerHTML (c5e8287)

## <small>0.5.5 (2026-07-02)</small>

* fix: update license header to remove warning (148d9ca)
* chore(release): engine-database v0.7.2 (365bf4f)

## <small>0.5.4 (2026-07-02)</small>

* fix: add error handling (554f3d9)
* fix: fix up build and deploy issues from clean cloned code (45f9afb)

## <small>0.5.3 (2026-07-02)</small>

* fix: exclude node_modules from licence check (97115f3)
* chore(release): engine-database v0.7.1 (cdf60c3)

## <small>0.5.2 (2026-07-01)</small>

* fix(database): resolve RDS vCPU/memory per database engine (b72b53f)
* chore: delete unused docs lockfiles (f7fa07e)
* chore(release): engine-database v0.5.1 (b12baef)
* chore(release): engine-database v0.5.2 (f612669)
* chore(release): engine-database v0.6.0 (3288819)
* chore(release): engine-database v0.7.0 (7e922a4)
* docs: improvements to Worfklow UI text (62ef4f1)
* docs: suggested improvements to BPMN props UI text (c57a68d)
* docs: suggested improvements to engines UI (9b050ad)
* docs: suggested improvements to system admin UI text (25bc463)
* docs: suggested improvements to UI text (06d2a1c)

## <small>0.5.1 (2026-06-24)</small>

* fix(database): licence model for sql server (74b57dd)
* chore: add required mcp headers (5e64371)
* chore(release): engine-database v0.5.0 (1577433)

## 0.5.0 (2026-06-24)

* feat(database): add jwt middleware to engine api (bef806e)
* chore(infra): disable cognito self signup, reduce session time out (265e480)

## 0.4.0 (2026-06-19)

* fix(infra): address MR review on deploy.sh and set-callback Lambda (1721c9a)
* feat(infra): wire deploy config through CDK and harden EC2 bootstrap (25239fd)
* chore(release): engine-database v0.4.0 (4584f47)

## <small>0.3.1 (2026-06-16)</small>

* fix(ci): remove duplicate docstring in ai-review.py (49eb322)
* chore: add nx-plugin licence generator; generate licence headers for all files (e1164ec)
* chore: fix docs build (404b817)
* chore: remove unused bpmn viewer, restore watermark for bpmn-js license (f6f6db2)
* chore(release): engine-database v0.3.0 (4f18d74)

## 0.3.0 (2026-06-12)

* feat(backend): get current user api (59e2298)
* chore: update nx-plugin to 1.0.0-rc (e733ad7)
* chore(release): engine-database v0.2.4 (ef656ef)

## <small>0.2.3 (2026-06-12)</small>

* fix(security): address semgrep findings from branch probe scan (040f4df)
* fix(security): clear remaining low/moderate audit findings (c923bd7)
* fix(security): replace AWS example credentials in docs with placeholders (428e3a1)
* chore(release): engine-database v0.2.2 (0193732)
* chore(release): engine-database v0.2.3 (9b2fb8c)

## <small>0.2.2 (2026-06-11)</small>

* style: formatting autofixes from pnpm lint (174c01a)
* fix(security): upgrade dependencies with critical/high severity CVEs (5af8e6a), closes package.json#pnpm
* chore(release): engine-database v0.2.0 (9203853)
* chore(release): engine-database v0.2.1 (481c481)
* chore(security): add gitleaks config suppressing reviewed [secure] positives (5e9fb11)

## <small>0.2.1 (2026-06-09)</small>

* fix(frontend): remove delay before cards are clickable in task board, stop... (bf714e3)
* fix(infra): add describe region iam permission (406a467)
* docs: added internal user guide (9555d4d)
* chore(release): engine-database v0.1.3 (9496ada)
* chore(release): engine-database v0.1.4 (d9c57f3)
* chore(release): engine-database v0.1.5 (3bb6f48)
* chore(release): engine-database v0.1.6 (94bf762)
* chore(release): engine-database v0.1.7 (ec9aaec)

## 0.2.0 (2026-06-04)

* feat(infra): add cfn output for mat url (215725f)
* feat(platform): group engines by name and move platform version to nav bar (248cfcf)
* chore(release): engine-database v0.1.1 (2275a92)
* chore(release): engine-database v0.1.2 (7a2f820)

## <small>0.1.1 (2026-06-03)</small>

* fix(database): correct migration decision logic for minimal cutover downtime (9d2b342)
