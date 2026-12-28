-- ============================================================================
-- Migration 076: User profiles (display name, job title, avatar)
-- ============================================================================
-- Auth0 stays the identity source: users.name / users.email keep mirroring
-- what Auth0 says on every sign-in (sync-user). What a person chooses to show
-- inside NeuroCann lives next to it and wins when set:
--
--   users.display_name  the name shown in the header, team lists and chat
--   users.title         job title ("Head grower", "Compliance lead")
--
-- The profile picture is stored the way plant health photos are (migration
-- 075): bytes in Postgres, one JPEG downsized client-side (≤ 512 px, ~500 KB),
-- served through a signed expiring URL (netlify/functions/user-avatar.ts) so
-- <img src> works without a Bearer token. One row per user; replacing the
-- picture overwrites the row, removing it deletes the row, so there are no
-- orphaned blobs to reap. utils/avatarStore.ts is the only reader/writer.
--
-- Run: node scripts/run-migration.mjs migrations/076_user_profiles.sql
-- ============================================================================

ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name VARCHAR(120);
ALTER TABLE users ADD COLUMN IF NOT EXISTS title VARCHAR(120);

CREATE TABLE IF NOT EXISTS user_avatars (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    media_type VARCHAR(40) NOT NULL,
    width INTEGER CHECK (width IS NULL OR width > 0),
    height INTEGER CHECK (height IS NULL OR height > 0),
    byte_size INTEGER NOT NULL CHECK (byte_size > 0),
    data BYTEA NOT NULL,
    -- Bumps on every replace; part of the signed URL so browsers never show a stale cached picture.
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_avatars_company
    ON user_avatars (company_id);
