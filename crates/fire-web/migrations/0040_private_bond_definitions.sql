-- Immutable versions of private bond terms, separate from actual portfolio trades.
CREATE TABLE private_bond_definitions (
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    id uuid NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    definition jsonb NOT NULL,
    archived boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id,id,revision)
);
