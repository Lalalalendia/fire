-- Immutable reports computed by the server, not executable financial plans.
CREATE TABLE financial_funding_calculations (
    profile_id uuid NOT NULL,
    situation_id uuid NOT NULL,
    group_id uuid NOT NULL,
    id uuid NOT NULL,
    revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 32),
    group_revision bigint NOT NULL,
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    as_of date NOT NULL,
    calculation_version text NOT NULL,
    preview_token text NOT NULL CHECK (preview_token ~ '^[0-9a-f]{64}$'),
    assumptions jsonb NOT NULL,
    result jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id,situation_id,group_id,id,revision),
    FOREIGN KEY (profile_id,situation_id,group_id,group_revision)
        REFERENCES financial_funding_group_versions(profile_id,situation_id,id,revision)
        ON DELETE CASCADE
);
