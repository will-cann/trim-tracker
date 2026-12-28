-- Existing members can opt in under Settings → Profile without interrupting
-- their next shift. New members (including invites) start with NULL = undecided.
ALTER TABLE users ADD COLUMN IF NOT EXISTS work_preferences jsonb DEFAULT '"skipped"'::jsonb;
ALTER TABLE users ALTER COLUMN work_preferences DROP DEFAULT;
