# Sites deployment migration packaging

The normal managed deployment consumes the SQL in its uploaded tar archive.
`package-sites-deployment.mjs` builds and archives `dist/.openai/drizzle` using
`sites-deployment-migrations.mjs`; canonical source SQL and journal history stay
unchanged. The bundled packager copies source SQL over generated SQL, so its
archive must not replace this deployment archive.

Before each deployment, capture the exact table/column names using the Sites
read-only overview/table operations. Save `{project_id,captured_at,tables}` to
an ignored `.sites-runtime/migration-schema.json`; `tables` maps each table to
its complete column-name array. No private row contents or credentials belong
in this file. Commit source changes before packaging, then run:

```text
node scripts/sites-deployment-migration-check.mjs
node scripts/package-sites-deployment.mjs --schema-file .sites-runtime/migration-schema.json --archive <absolute-tar-path>
```

The build verifies the Site ID and schema freshness, emits whole views/triggers
on one physical D1 exec line, retains existing columns and C/W values, uses
conditional creates and preserves the existing control row. A regenerated
package after successful migration retains accounting instead of backfilling it
again. An unexpected partial accounting state stops packaging for reconciliation.

Synchronize the same clean commit with the supported Sites source helper, then
pass this generated archive and verified pushed commit to native save/deploy.
Keep the existing DB/BUCKET bindings and saved rollback version. The hosted
acceptance test is the native deployment result, followed by live persistence
smokes. No application request runs a migration or recovery helper.

## Operator reference

The failed Eddy candidate is `429013bb2046b8afb9978502c03735a285ae931e`.
Version 29 remains live. This repair does not deploy, change hosting/OAuth/MCP
configuration, rewrite applied SQL or modify production storage.

Run the disposable compatibility/recovery check with:

```text
node scripts/sites-migration-recovery-check.mjs
```

It reproduces two distinct `incomplete input: SQLITE_ERROR` failures that match
all schema facts exposed by the live table reader:

- `0010`: D1 `exec()` splits the multiline `revision_contents` view at a newline.
- `0011`: semicolon splitting truncates `project_delete_accept` before `END`;
  executing that migration as a D1 batch rolls back its tables and columns too.

The managed runner source, views/indexes and migration ledger are unavailable.
These reproductions establish compatible failure modes, not which mode occurred
in the managed deployment. The normal Drizzle statement-breakpoint parser
successfully executes both constructs. Packaging copies SQL without rewriting it.
The previous clean-0006 checks used that parser and transactional D1 batches.

`recoverSitesMigrations(db, completedThrough, directory)` is an operator-only
recovery path for a verified `0006` or `0009` prefix. It uses the installed
Drizzle parser, preserves complete view/trigger statements, validates the initial
schema, completes any existing `0010` additions and applies the remaining
migrations through `0015`. It never reruns `0007` against existing C/W values.
Existing `0010` objects must match the original definitions; columns must match
the snapshot's types, nullability and defaults. Seed insertion preserves an
existing control row. No table/column is dropped to repair the partial state.

Each remaining migration and its hash are committed together in the separate
`eddy_migration_recovery` table. A contiguous hash-checked prefix fences retries,
including a lost commit acknowledgement, so accounting backfills and trigger
replacement cannot run twice. The helper does not change R2 or accept remote
credentials. Existing migrations, snapshots and their journal remain unchanged.
Use the same migration file bytes on every attempt; a checkout line-ending
conversion changes hashes and correctly stops an in-progress recovery.

Before using this path on live storage, the managed platform operator must:

1. Inspect the actual views/indexes and provider ledger, establish the completed
   prefix, and confirm the runner's rejected statement and execution boundaries.
2. Stop writers and reclamation for the duration of recovery. The helper assumes
   exclusive operator access; it is never safe as an application request handler.
3. Execute the validated recovery statements through a supported D1 connection
   and reconcile the provider ledger with the resulting schema through `0015`.
   The independent recovery ledger does not perform that reconciliation.
4. Ensure subsequent hosted migration execution preserves complete statements
   and skips the reconciled history before saving/retrying a replacement version.

The hosting build deliberately does not invoke this operator helper. An appended
SQL migration cannot bypass an earlier rejected migration, and SQLite cannot
conditionally add an already-present column with `ADD COLUMN IF NOT EXISTS`.
Rewriting an uncertain applied prefix would not solve those problems safely.
