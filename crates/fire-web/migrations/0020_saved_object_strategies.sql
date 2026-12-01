CREATE TABLE saved_object_strategies (
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    id uuid NOT NULL,
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    selection jsonb NOT NULL,
    snapshot jsonb NOT NULL,
    result jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, id)
);
CREATE INDEX saved_object_strategies_recent ON saved_object_strategies(profile_id, created_at DESC, id);
