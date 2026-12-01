CREATE TABLE private_portfolios (
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    id uuid NOT NULL,
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    input jsonb NOT NULL,
    result jsonb NOT NULL,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, id)
);
