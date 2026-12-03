-- Existing hashes, owners and expiry dates are deliberately unchanged.
-- The opening time of legacy sessions is unknown, not the migration time.
ALTER TABLE sessions
    ADD COLUMN session_id uuid NOT NULL DEFAULT gen_random_uuid(),
    ADD COLUMN created_at timestamptz;
ALTER TABLE sessions ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE sessions ADD CONSTRAINT sessions_public_id_unique UNIQUE (session_id);
