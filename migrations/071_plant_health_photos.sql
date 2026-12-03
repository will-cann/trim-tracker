-- ============================================================================
-- Migration 071: Photos on plant health events
-- ============================================================================
-- A grower walking a flower room photographs what they log: the grey mould
-- inside a cola, the mite damage on a leaf. The photo rides with the event so
-- the log, the table panel and (later) the AI can show what was seen, not
-- just a severity number.
--
-- Bytes live in Postgres for now (one row per capture, full image + a
-- thumbnail, both JPEG downsized client-side). netlify/functions/utils/
-- photoStore.ts is the only reader/writer of plant_health_photo_blobs, so an
-- object store can replace the table later without touching callers.
--
-- One capture logged on several plants at once shares one blob: the
-- attachment rows in plant_health_photos point at it, one per event.
--
-- Run: node scripts/run-migration.mjs migrations/071_plant_health_photos.sql
-- ============================================================================

-- ── Blob store ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS plant_health_photo_blobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    media_type VARCHAR(40) NOT NULL,
    width INTEGER CHECK (width IS NULL OR width > 0),
    height INTEGER CHECK (height IS NULL OR height > 0),
    byte_size INTEGER NOT NULL CHECK (byte_size > 0),
    data BYTEA NOT NULL,
    -- Small JPEG (~320 px long edge) for lists and hover cards.
    thumb BYTEA,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_plant_health_photo_blobs_company
    ON plant_health_photo_blobs (company_id, created_at DESC);

-- ── Attachments: which event a capture belongs to ───────────────────────────
CREATE TABLE IF NOT EXISTS plant_health_photos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    event_id UUID NOT NULL REFERENCES plant_health_events(id) ON DELETE CASCADE,
    blob_id UUID NOT NULL REFERENCES plant_health_photo_blobs(id) ON DELETE CASCADE,
    caption TEXT,
    -- When the photo was taken, if the client knows (defaults to upload time).
    taken_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_plant_health_photos_event
    ON plant_health_photos (event_id, taken_at);

CREATE INDEX IF NOT EXISTS idx_plant_health_photos_blob
    ON plant_health_photos (blob_id);
