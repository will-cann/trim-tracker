-- Delete companies that nothing refers to.
--
-- Background: until the per-email advisory lock in
-- netlify/functions/utils/auth.ts (provisionUser), a brand-new sign-up's
-- first few concurrent requests each auto-provisioned, leaving 3–5 `companies`
-- rows per person: one that the user ended up in, the rest empty. This script
-- removes the empty ones. A company is "empty" when no row in any table that
-- carries a company_id column points at it — users included — so a company
-- someone is a member of, or that holds any data at all, is never touched.
--
-- The list of owning tables is discovered from information_schema at run time
-- (every table with a `company_id` column, other than `companies` itself), so
-- a table added after this script was written is still checked.
--
-- How to run (psql; the Neon SQL editor also works since it is one script):
--
--   psql "$DATABASE_URL" -f scripts/sql/dedupe-empty-companies.sql
--
-- As written the script ends with ROLLBACK, so it is a dry run: it prints the
-- tables it checked, the companies it would delete, and the delete's row
-- count, then undoes the delete. Read the preview; when it is right, change
-- the final ROLLBACK to COMMIT and run it again. Never run this against
-- production from a shell that has the prod URL in .env: follow the
-- `.env.production.local` rule in CLAUDE.md and clear the file afterwards.

BEGIN;

-- 1. Which tables count as "owning" a company.
CREATE TEMP TABLE company_owned_tables ON COMMIT DROP AS
SELECT c.table_schema, c.table_name
  FROM information_schema.columns c
  JOIN information_schema.tables t
    ON t.table_schema = c.table_schema AND t.table_name = c.table_name
 WHERE c.column_name = 'company_id'
   AND c.table_schema = 'public'
   AND t.table_type = 'BASE TABLE'
   AND c.table_name <> 'companies'
 ORDER BY c.table_name;

-- Preview: the tables that will be checked.
SELECT table_name AS checked_table FROM company_owned_tables ORDER BY 1;

-- 2. Candidates: every company, minus any that some owning table refers to.
CREATE TEMP TABLE empty_companies ON COMMIT DROP AS
SELECT id, name, created_at FROM companies;

DO $$
DECLARE
    owner RECORD;
    removed BIGINT;
BEGIN
    FOR owner IN SELECT table_schema, table_name FROM company_owned_tables LOOP
        EXECUTE format(
            'DELETE FROM empty_companies e WHERE EXISTS (SELECT 1 FROM %I.%I o WHERE o.company_id = e.id)',
            owner.table_schema, owner.table_name
        );
        GET DIAGNOSTICS removed = ROW_COUNT;
        IF removed > 0 THEN
            RAISE NOTICE 'kept % compan% referenced by %', removed, CASE WHEN removed = 1 THEN 'y' ELSE 'ies' END, owner.table_name;
        END IF;
    END LOOP;
END $$;

-- Preview: the companies that will be deleted. Each has zero users and zero
-- rows in every table listed above. Duplicates of the same sign-up show as
-- same-named rows created seconds apart.
SELECT e.id,
       e.name,
       e.created_at,
       (SELECT COUNT(*) FROM companies c WHERE c.name = e.name) AS companies_with_this_name
  FROM empty_companies e
 ORDER BY e.name, e.created_at;

SELECT COUNT(*) AS companies_to_delete FROM empty_companies;

-- 3. The delete. Nothing cascades because nothing references these rows; the
-- belt-and-braces NOT EXISTS over users guards against a member added between
-- the preview and this statement.
DELETE FROM companies c
 USING empty_companies e
 WHERE c.id = e.id
   AND NOT EXISTS (SELECT 1 FROM users u WHERE u.company_id = c.id)
RETURNING c.id, c.name, c.created_at;

-- Dry run by default. Change to COMMIT once the preview above is what you expect.
ROLLBACK;
