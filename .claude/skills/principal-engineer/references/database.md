# Database checklist

Contents: tenant isolation with row-level security, migrations, sources.

## Tenant isolation (PostgreSQL row-level security)

- **RLS on every tenant table,** keyed by `organization_id` or an owner column. With RLS on and no policy, PostgreSQL denies every row, so a new table gets its policies in the same migration.
- **Who bypasses it.** Superusers and roles with `BYPASSRLS` always do. A table owner does too, unless the table has `FORCE ROW LEVEL SECURITY`. So the application role is not the owner, and each use of the privileged client carries its own organization check and stays inside the budget (`backend/scripts/rls-bypass-baseline.json`, `npm run check:rls`).
- **Policies are OR-ed.** Permissive policies (the default) combine with OR: an old owner-only policy still grants access after a newer organization policy exists. To tighten access, replace the old policy, or add an `AS RESTRICTIVE` policy (those combine with AND, and need at least one permissive policy to grant anything).
- **`USING` and `WITH CHECK`.** `USING` decides the rows a caller sees, `WITH CHECK` the rows a caller may write. Without a `WITH CHECK`, the `USING` expression is used for both. Write both when they differ, or an update can move a row to another organization.
- **Views.** A view applies its owner's policies by default, which exposes every tenant's rows. A view over tenant tables is created `WITH (security_invoker = true)`.
- **`SECURITY DEFINER` functions.** They run as their owner, past RLS. Each one sets `search_path` to trusted schemas with `pg_temp` last, checks the caller's organization itself, and in the same transaction revokes `EXECUTE` from `PUBLIC` and grants it to the roles that need it.
- **Constraints do not obey RLS.** Unique, primary-key and foreign-key checks see every tenant's rows, so a cross-tenant unique key tells a caller that another tenant holds the value. Scope tenant data's unique keys by organization.
- **`TRUNCATE` and `REFERENCES` are not subject to RLS.** Do not grant them to the application role.
- **Tenant context is transaction-local,** never session-level behind a connection pooler.
- **Caches.** A process-wide cache is keyed by organization (or caller) and size-bounded, or it holds only rows with `organization_id IS NULL`.
- **A test proves isolation:** an outsider and a removed member cannot read, update or delete.

## Migrations

- Each file carries its own `BEGIN`/`COMMIT`, is idempotent (safe to run twice) and takes the next free number. One that changes data or policies has a SQL test (`backend/test/sql`). It is never edited after it has been applied anywhere.
- The agent never applies a migration to a real database. On a shared local database, apply it only after its pull request has merged.
- A migration that works in the full stack must also work where an optional table is missing (the local stack without the catalog): guard with `to_regclass`.
- **Expand, then contract.** Deployed code keeps running while a migration is applied. Add the new column or table first, ship the code that uses it, backfill, and remove the old one in a later release. One pull request never drops or renames what deployed code still reads.
- **Say how it is undone.** A dropped column or a rewritten value cannot be reverted by reverting the commit.

On a table that is large or busy in production, also:

- **Fail fast on locks.** Most `ALTER TABLE` forms take an `ACCESS EXCLUSIVE` lock, which blocks reads too, and while it waits every later query queues behind it. Start the transaction with `SET LOCAL lock_timeout = '5s'` so the migration gives up and can be run again, where otherwise it stalls the application.
- **Indexes.** `CREATE INDEX CONCURRENTLY` does not block writes but cannot run inside a transaction: mark the file `-- migrate: no-transaction`. A failed build leaves an `INVALID` index that `IF NOT EXISTS` would then skip, so drop an invalid one before creating.
- **Constraints.** Add a foreign key or `CHECK` as `NOT VALID` (no table scan), then `VALIDATE CONSTRAINT` in a later statement (it does not block writes). For `NOT NULL`, validate a `CHECK (col IS NOT NULL)` first: `SET NOT NULL` then skips its scan.
- **Backfills** run in batches, not as one `UPDATE` of the whole table.

On a small table a plain `ALTER TABLE` is correct. Do not add ceremony the data does not need.

## Sources (checked December 2026, PostgreSQL 19 documentation)

- "Row Security Policies" and `CREATE POLICY`: bypass by owners and `BYPASSRLS`, default deny, permissive OR and restrictive AND, constraints and covert channels.
- `CREATE VIEW`: `security_invoker`.
- `CREATE FUNCTION`, "Writing SECURITY DEFINER Functions Safely": `search_path` with `pg_temp` last, revoking `EXECUTE` from `PUBLIC` in the same transaction.
- `ALTER TABLE`, `CREATE INDEX` and "Explicit Locking": lock levels, `NOT VALID` and `VALIDATE CONSTRAINT`, `CONCURRENTLY`, `lock_timeout`.
