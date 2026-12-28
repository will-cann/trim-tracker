-- ============================================================================
-- 077: SOPs v2 — department-agnostic SOP documents with versions
-- ============================================================================
-- An SOP is a title + metadata + a JSONB block document (shared/sop/schema.ts:
-- sections of steps / text / checklists / callouts). `draft_content` is the
-- working copy the builder edits; publishing snapshots it into `sop_versions`
-- and points `current_version_id` at the snapshot. Department is a label from
-- the RBAC department list (users.departments), not a schema.
--
-- `process_templates` (the executable extraction pathway that runs and the
-- planner depend on) is left alone; `process_templates.sop_id` lets an
-- extraction SOP point at the run template(s) it documents.

CREATE TABLE IF NOT EXISTS sops (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    title VARCHAR(200) NOT NULL,
    department VARCHAR(50),                      -- cultivation | post_harvest | trim | extraction | lab | compliance | procurement | NULL = company-wide
    tags TEXT[] NOT NULL DEFAULT '{}',
    status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
    draft_content JSONB NOT NULL DEFAULT '{"version":1,"sections":[]}'::jsonb,
    current_version_id UUID,                     -- FK added below, after sop_versions exists
    source VARCHAR(20) NOT NULL DEFAULT 'blank',  -- blank | import | describe
    owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
    content_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at TIMESTAMPTZ,
    archived_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sops_company_status ON sops(company_id, status);
CREATE INDEX IF NOT EXISTS idx_sops_company_department ON sops(company_id, department);

CREATE TABLE IF NOT EXISTS sop_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sop_id UUID NOT NULL REFERENCES sops(id) ON DELETE CASCADE,
    version_no INTEGER NOT NULL,
    title VARCHAR(200) NOT NULL,
    content JSONB NOT NULL,
    change_note TEXT,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (sop_id, version_no)
);

CREATE INDEX IF NOT EXISTS idx_sop_versions_sop ON sop_versions(sop_id, version_no DESC);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'sops_current_version_fk'
    ) THEN
        ALTER TABLE sops
            ADD CONSTRAINT sops_current_version_fk
            FOREIGN KEY (current_version_id) REFERENCES sop_versions(id) ON DELETE SET NULL;
    END IF;
END $$;

-- Bridge: an extraction run template can cite the SOP that documents it.
ALTER TABLE process_templates
    ADD COLUMN IF NOT EXISTS sop_id UUID REFERENCES sops(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_process_templates_sop ON process_templates(sop_id);

-- updated_at trigger (function exists since 001)
DROP TRIGGER IF EXISTS update_sops_updated_at ON sops;
CREATE TRIGGER update_sops_updated_at
    BEFORE UPDATE ON sops
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();
