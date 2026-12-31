-- 080: Required photos on extraction workflow steps
--
-- An SOP step can demand a photo before the run it belongs to can be
-- finalized ("photo of the press plates and gauge", "label on the jar").
-- The requirement lives on process_steps next to requires_weight /
-- requires_timestamp (migration 047) and is SNAPSHOTTED onto the run step
-- when a run is created: save-process-template deletes and re-inserts steps,
-- so template_step_id goes NULL on in-flight runs after any SOP edit, and a
-- Finalize gate must not change under an operator's feet.
--
-- Photo bytes live in Postgres like plant health photos (075), avatars (076)
-- and bug screenshots (078): the client downsizes to <= 1600 px JPEG, so a
-- row is a few hundred KB. `storage` / `object_key` are reserved so an object
-- store can take over per row later without a data migration.
--
-- Additive and safe to run before the code that uses it deploys.

ALTER TABLE process_steps
    ADD COLUMN IF NOT EXISTS requires_photo BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS photo_prompt TEXT,
    ADD COLUMN IF NOT EXISTS photo_min_count SMALLINT NOT NULL DEFAULT 1
        CHECK (photo_min_count >= 1 AND photo_min_count <= 6);

COMMENT ON COLUMN process_steps.requires_photo IS 'If true, the run cannot be finalized until this step has at least photo_min_count photos.';
COMMENT ON COLUMN process_steps.photo_prompt IS 'What the operator should photograph, shown next to the capture button.';
COMMENT ON COLUMN process_steps.photo_min_count IS 'Photos needed on this step when requires_photo is true (1-6).';

ALTER TABLE extraction_run_steps
    ADD COLUMN IF NOT EXISTS requires_photo BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS photo_prompt TEXT,
    ADD COLUMN IF NOT EXISTS photo_min_count SMALLINT NOT NULL DEFAULT 1;

COMMENT ON COLUMN extraction_run_steps.requires_photo IS 'Snapshot of process_steps.requires_photo taken when the run was created; the Finalize gate reads this, never the template.';

CREATE TABLE IF NOT EXISTS extraction_run_photos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    run_id UUID NOT NULL REFERENCES extraction_runs(id) ON DELETE CASCADE,
    -- NULL = a run-level photo (e.g. the finished output), not tied to a step.
    run_step_id UUID REFERENCES extraction_run_steps(id) ON DELETE SET NULL,
    media_type VARCHAR(40) NOT NULL,
    width INTEGER CHECK (width IS NULL OR width > 0),
    height INTEGER CHECK (height IS NULL OR height > 0),
    byte_size INTEGER NOT NULL CHECK (byte_size > 0),
    -- 'db' = bytes in `data`; reserved values point `object_key` at an object store.
    storage VARCHAR(8) NOT NULL DEFAULT 'db' CHECK (storage IN ('db', 'r2', 's3')),
    data BYTEA,
    -- Small JPEG (~320 px long edge) for strips and lists.
    thumb BYTEA,
    object_key TEXT,
    caption TEXT,
    taken_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    CHECK (storage <> 'db' OR data IS NOT NULL),
    CHECK (storage = 'db' OR object_key IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_extraction_run_photos_run
    ON extraction_run_photos (run_id, taken_at);

CREATE INDEX IF NOT EXISTS idx_extraction_run_photos_step
    ON extraction_run_photos (run_step_id);

CREATE INDEX IF NOT EXISTS idx_extraction_run_photos_company
    ON extraction_run_photos (company_id, created_at DESC);

COMMENT ON TABLE extraction_run_photos IS 'Photos taken during an extraction run, per step (run_step_id) or for the run as a whole. Bytes inline (storage=db) behind netlify/functions/utils/runPhotoStore.ts; served through HMAC-signed expiring URLs.';
