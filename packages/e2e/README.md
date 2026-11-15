# Access-control end-to-end tests

Playwright specs that verify MAT's role-based access control **as several users at once**:
who can see what, who can do what, and — crucially — that the backend refuses whatever the
console hides.

Deployed-only, by necessity: local mode bypasses every permission check by design (R2), so
there is nothing to assert there.

## Running

```bash
export MAT_E2E_BASE_URL=https://<your-instance>
export MAT_E2E_USER_POOL_ID=<cognito-user-pool-id>
export MAT_E2E_ADMIN_USERNAME=<an existing mat-admins member>
export MAT_E2E_ADMIN_PASSWORD=<their password>
export MAT_E2E_REGION=ap-southeast-2                 # default
# In network-restricted environments, point at the distro's chromium:
export PLAYWRIGHT_CHROMIUM_PATH=/usr/bin/chromium

pnpm nx e2e @mat/e2e            # or: cd packages/e2e && npx playwright test
```

AWS credentials must be available to the shell: `global-setup` creates the cast in Cognito
with `cognito-idp:Admin*`.

The suite needs a **ready `mat-database` engine** on the target instance — the fixture
migrations run its SQL Server workflow, and the operator's role grants one of its tasks.

## What it sets up

`global-setup` creates seven users (idempotently — they persist between runs), signs each
in once, and seeds two migrations:

| User | Holds | There to show |
| --- | --- | --- |
| `sysadmin` | System Admin, via the `mat-admins` group | everything, everywhere (R8) |
| `migrationManager` | Migration Manager | sees every migration, administers none (O5) |
| `workflowManager` | Workflow Manager | workflow authoring only; no migrations |
| `owner` | Migration Manager, and owns the shared migration | Migration Admin in its own migration (R3) |
| `operator` | a custom role: `migration:details.view` + `mat-database:discovery` | one engine task, and nothing else (R5) |
| `reader` | a custom role: `migration:details.view` | read-only membership |
| `outsider` | nothing at all | authenticated ≠ authorised (criterion 1) |

Two migrations: `shared` (the cast collaborates on it) and `other` (nobody in the cast is a
member) — one migration cannot demonstrate isolation.

## How the specs are written

Every claim is made **twice**: once as the console renders it, once against the API with
that user's own session.

```ts
await reader.expectOfferedButDisabled(/edit migration/i);   // what the console offers
expect(wasRefused(await api.mutate('migrations.update', …))).toBe(true);  // what the backend allows
```

That pairing is the point. A spec that only clicked would pass while a button sat there
enabled and broken; a spec that only called the API would not notice the console offering
an action that cannot work. The reported bug this suite is a response to — *"the user can't
perform the task but the button on the UI is enabled"* — lives exactly in the gap between
the two.

Notes on conventions:

- `as(user)` returns a `ConsolePage` already signed in; `apiAs(user)` returns a client on
  the same session. Both can be held for two users at once, which is how "same page,
  different user" assertions are written.
- `wasRefused()` accepts `403` **or** `404`: MAT answers `404` when confirming a
  migration's existence would itself leak, so insisting on `403` would make correct
  behaviour look like a failure.
- The suite runs serially (one worker). Some specs grant and revoke roles, so parallel runs
  would race each other's fixtures.

## Artifacts

Set `MAT_E2E_ARTIFACT_DIR` to keep reports and traces under the repo's task convention:

```bash
MAT_E2E_ARTIFACT_DIR=.claude/tasks/<task-name>/rbac-e2e npx playwright test
```

## Relationship to `engines/database/e2e`

That suite tests the database engine's *migration workflows*; this one tests the
**platform's** access control. They are separate projects because `engines/database` is an
independent workspace that shares no code with the platform — `LoginPage` is duplicated
here for that reason, and the shape of the two suites (env resolver, global setup, page
objects) is deliberately the same so that knowing one means knowing the other.
