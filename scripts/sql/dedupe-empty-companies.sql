-- Delete duplicate companies that no person has ever used.
--
-- Background: until the per-email advisory lock in
-- netlify/functions/utils/auth.ts (provisionUser), a brand-new sign-up's
-- first few concurrent requests each auto-provisioned, leaving 3–5 `companies`
-- rows per person: one that the user ended up in, the rest empty. This script
-- removes the empty ones.
--
-- "Empty" cannot mean "no row in any company_id table": provisioning, the
-- daily crons and the catalog migrations give every company rows the moment
-- it exists (a billing row, starter credits, metric snapshots, the product
-- type / supply / SOP catalogs). So a company is deletable when
--
--   1. it has zero users, and
--   2. every row that points at it lives in a BOOKKEEPING table below and
--      looks machine-made (the per-table guard finds no operator-shaped row),
--   3. and it is not on the protected list.
--
-- Any row in any other company_id table (plants, packages, harvests, trim
-- sessions, tasks, rooms, strains, metrc connections, invoices, ...) keeps
-- the company. The set of owning tables is discovered from information_schema
-- at run time, so a table added after this script was written is a blocker
-- by default; add it to the allowlist only once you have checked what
-- writes it.
--
-- How to run (psql; the Neon SQL editor also works since it is one script):
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/dedupe-empty-companies.sql
--
-- As written the script ends with ROLLBACK, so it is a dry run: it prints the
-- tables it checked, the companies it would delete with the bookkeeping rows
-- each carries, the companies it keeps and why, and the delete's row counts,
-- then undoes everything. Read the preview; when it is right, copy the file,
-- change the final ROLLBACK to COMMIT in the copy and run that. Never run this
-- against production from a shell that has the prod URL in .env: follow the
-- `.env.production.local` rule in CLAUDE.md and clear the file afterwards.

BEGIN;

-- 1. Bookkeeping tables: rows here are created by code, never typed in by an
--    operator, so they do not make a company "used". `guard` is a predicate
--    over a row alias `o`; a row matching it is operator data and blocks the
--    delete. The tables are deleted in this order before the company row
--    (everything here also cascades from companies; the explicit deletes are
--    for the row counts in the log).
CREATE TEMP TABLE bookkeeping_tables (
    ord        INT,
    table_name TEXT PRIMARY KEY,
    why        TEXT,
    guard      TEXT
) ON COMMIT DROP;

INSERT INTO bookkeeping_tables VALUES
  (1, 'metric_snapshots',  'cron-compute-metrics writes one row per metric per day for every company', NULL),
  (2, 'metric_runs',       'cron-compute-metrics run log',                                               NULL),
  (3, 'ai_credit_ledger',  'starter / monthly credit grants written by provisioning and cron-billing-daily',
      -- a reserve/settle row, or one tied to a person, means AI was actually used
      $g$ o.entry_type <> 'grant' OR o.user_id IS NOT NULL
          OR COALESCE(o.input_tokens, 0) + COALESCE(o.output_tokens, 0) > 0 $g$),
  (4, 'ai_credit_grants',  'the grants behind those ledger rows', NULL),
  (5, 'billing_accounts',  'ensureBillingAccount / migration 072 backfill: one row per company at creation',
      -- anyone who ever reached the payment provider is a customer, not a duplicate
      $g$ o.provider_customer_id IS NOT NULL OR o.provider_subscription_id IS NOT NULL
          OR o.provider_payment_method_token IS NOT NULL OR o.paid_metrc_seats > 0
          OR o.account_credit_cents <> 0 $g$),
  (6, 'supply_items',      'migrations 035b/079 and ensurePrerollSupplies seed the same supply catalog into every company',
      -- an operator-typed item has a name no other company shares and/or has been edited
      $g$ o.updated_at <> o.created_at
          OR (SELECT COUNT(DISTINCT s.company_id) FROM supply_items s
               WHERE s.name = o.name AND s.company_id <> o.company_id) < 3 $g$),
  (7, 'supply_pools',      'migration 035 and ensurePrerollSupplies; no endpoint lets an operator create a pool', NULL),
  (8, 'process_templates', 'migrations 051/081 and get-process-templates seed preset SOPs (steps cascade)',
      $g$ NOT o.is_preset $g$),
  (9, 'product_types',     'migrations 046/049/052/079 and ensurePrerollProducts seed the same catalog into every company',
      -- seed names are shared by the whole fleet; an operator-created type is not
      $g$ (SELECT COUNT(DISTINCT p.company_id) FROM product_types p
            WHERE p.name = o.name AND p.company_id <> o.company_id) < 3 $g$);

-- 2. Companies that are never deleted, whatever the data says.
CREATE TEMP TABLE protected_companies ON COMMIT DROP AS
SELECT id, 'listed: Cherry Cannabis' AS reason FROM companies
 WHERE id = '5b1c2e3a-7d4f-4a6b-9c8e-0f1a2b3c4d5e'
UNION ALL
SELECT id, 'listed: NC Testing (d0d34e1c-…)' FROM companies WHERE id::text LIKE 'd0d34e1c%'
UNION ALL
SELECT DISTINCT u.company_id, 'member: ' || u.email FROM users u
 WHERE lower(u.email) IN ('wgparkhurst1@gmail.com', 'will@neurocann.app');

-- 3. Which tables own company rows (every table with a company_id column).
CREATE TEMP TABLE company_owned_tables ON COMMIT DROP AS
SELECT c.table_schema, c.table_name,
       b.table_name IS NOT NULL AS is_bookkeeping
  FROM information_schema.columns c
  JOIN information_schema.tables t
    ON t.table_schema = c.table_schema AND t.table_name = c.table_name
  LEFT JOIN bookkeeping_tables b ON b.table_name = c.table_name
 WHERE c.column_name = 'company_id'
   AND c.table_schema = 'public'
   AND t.table_type = 'BASE TABLE'
   AND c.table_name <> 'companies';

DO $$
DECLARE missing TEXT;
BEGIN
    SELECT string_agg(b.table_name, ', ') INTO missing
      FROM bookkeeping_tables b
     WHERE NOT EXISTS (SELECT 1 FROM company_owned_tables o WHERE o.table_name = b.table_name);
    IF missing IS NOT NULL THEN
        RAISE EXCEPTION 'bookkeeping allowlist names tables that do not exist here: %', missing;
    END IF;
END $$;

-- Preview: the tables that will be checked and how each is treated.
SELECT table_name AS checked_table,
       CASE WHEN is_bookkeeping THEN 'bookkeeping (deleted with the company)' ELSE 'any row keeps the company' END AS treatment
  FROM company_owned_tables
 ORDER BY is_bookkeeping DESC, table_name;

-- 4. Candidates: userless, unprotected companies, minus any that a blocking
--    row or an operator-shaped bookkeeping row refers to. `kept_companies`
--    records the first reason each company survived.
CREATE TEMP TABLE kept_companies (
    id UUID PRIMARY KEY, name TEXT, created_at TIMESTAMPTZ, users BIGINT, reason TEXT
) ON COMMIT DROP;

INSERT INTO kept_companies
SELECT c.id, c.name, c.created_at,
       (SELECT COUNT(*) FROM users u WHERE u.company_id = c.id),
       COALESCE((SELECT string_agg(p.reason, '; ') FROM protected_companies p WHERE p.id = c.id), 'has users')
  FROM companies c
 WHERE EXISTS (SELECT 1 FROM users u WHERE u.company_id = c.id)
    OR EXISTS (SELECT 1 FROM protected_companies p WHERE p.id = c.id);

CREATE TEMP TABLE deletable_companies ON COMMIT DROP AS
SELECT c.id, c.name, c.created_at FROM companies c
 WHERE NOT EXISTS (SELECT 1 FROM kept_companies k WHERE k.id = c.id);

DO $$
DECLARE
    owner RECORD;
    removed BIGINT;
BEGIN
    -- Any row in a non-bookkeeping table keeps the company.
    FOR owner IN SELECT table_schema, table_name FROM company_owned_tables WHERE NOT is_bookkeeping ORDER BY table_name LOOP
        EXECUTE format(
            $f$ WITH moved AS (
                    DELETE FROM deletable_companies d
                     WHERE EXISTS (SELECT 1 FROM %I.%I o WHERE o.company_id = d.id)
                    RETURNING d.*)
                INSERT INTO kept_companies
                SELECT id, name, created_at, 0, 'row in ' || %L FROM moved $f$,
            owner.table_schema, owner.table_name, owner.table_name);
        GET DIAGNOSTICS removed = ROW_COUNT;
        IF removed > 0 THEN
            RAISE NOTICE 'kept % compan% referenced by %', removed, CASE WHEN removed = 1 THEN 'y' ELSE 'ies' END, owner.table_name;
        END IF;
    END LOOP;

    -- An operator-shaped row in a bookkeeping table keeps the company too.
    FOR owner IN SELECT table_name, guard FROM bookkeeping_tables WHERE guard IS NOT NULL ORDER BY ord LOOP
        EXECUTE format(
            $f$ WITH moved AS (
                    DELETE FROM deletable_companies d
                     WHERE EXISTS (SELECT 1 FROM public.%I o WHERE o.company_id = d.id AND (%s))
                    RETURNING d.*)
                INSERT INTO kept_companies
                SELECT id, name, created_at, 0, 'operator-shaped row in ' || %L FROM moved $f$,
            owner.table_name, owner.guard, owner.table_name);
        GET DIAGNOSTICS removed = ROW_COUNT;
        IF removed > 0 THEN
            RAISE NOTICE 'kept % compan% with operator-shaped rows in %', removed, CASE WHEN removed = 1 THEN 'y' ELSE 'ies' END, owner.table_name;
        END IF;
    END LOOP;
END $$;

-- 5. What each deletable company carries, per bookkeeping table.
CREATE TEMP TABLE deletable_rows (company_id UUID, table_name TEXT, rows BIGINT) ON COMMIT DROP;

DO $$
DECLARE b RECORD;
BEGIN
    FOR b IN SELECT table_name FROM bookkeeping_tables ORDER BY ord LOOP
        EXECUTE format(
            'INSERT INTO deletable_rows SELECT o.company_id, %L, COUNT(*) FROM public.%I o
              WHERE o.company_id IN (SELECT id FROM deletable_companies) GROUP BY o.company_id',
            b.table_name, b.table_name);
    END LOOP;
END $$;

-- Preview: the companies that will be deleted. Each has zero users, no row
-- outside the bookkeeping tables, and only machine-made rows inside them.
-- Duplicates of the same sign-up show as same-named rows created seconds
-- apart; `sibling_with_users` is how many companies of that name someone
-- actually belongs to.
SELECT d.id,
       d.name,
       d.created_at,
       (SELECT COUNT(*) FROM companies c WHERE c.name = d.name) AS companies_with_this_name,
       (SELECT COUNT(*) FROM companies c
         WHERE c.name = d.name AND EXISTS (SELECT 1 FROM users u WHERE u.company_id = c.id)) AS sibling_with_users,
       COALESCE((SELECT string_agg(r.table_name || '=' || r.rows, ', ' ORDER BY r.table_name)
                   FROM deletable_rows r WHERE r.company_id = d.id), '(nothing)') AS bookkeeping_rows
  FROM deletable_companies d
 ORDER BY d.name, d.created_at;

SELECT COUNT(*) AS companies_to_delete FROM deletable_companies;

-- Preview: the companies that stay, and the first reason each one stayed.
SELECT k.name, k.created_at, k.users, k.reason
  FROM kept_companies k
 ORDER BY k.name, k.created_at;

-- 6. The delete, in one transaction: bookkeeping rows first, then the company.
DO $$
DECLARE
    b RECORD;
    removed BIGINT;
BEGIN
    FOR b IN SELECT table_name FROM bookkeeping_tables ORDER BY ord LOOP
        EXECUTE format(
            'DELETE FROM public.%I o WHERE o.company_id IN (SELECT id FROM deletable_companies)',
            b.table_name);
        GET DIAGNOSTICS removed = ROW_COUNT;
        RAISE NOTICE 'deleted % row(s) from %', removed, b.table_name;
    END LOOP;
END $$;

-- Belt and braces: even if the candidate list were wrong, this statement
-- cannot remove a company that has a member, a Metrc connection, any
-- package / plant / harvest / trim / task row, or is on the protected list.
DELETE FROM companies c
 USING deletable_companies d
 WHERE c.id = d.id
   AND NOT EXISTS (SELECT 1 FROM users u WHERE u.company_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM metrc_connections m WHERE m.company_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM packages p WHERE p.company_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM plants p WHERE p.company_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM plant_batches p WHERE p.company_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM harvests h WHERE h.company_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM trim_sessions t WHERE t.company_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM human_tasks t WHERE t.company_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM protected_companies p WHERE p.id = c.id)
   AND c.id <> '5b1c2e3a-7d4f-4a6b-9c8e-0f1a2b3c4d5e'
   AND c.id::text NOT LIKE 'd0d34e1c%'
RETURNING c.id, c.name, c.created_at;

SELECT COUNT(*) AS companies_remaining FROM companies;

-- Dry run by default. Copy the file and change this to COMMIT once the
-- preview above is what you expect.
ROLLBACK;
