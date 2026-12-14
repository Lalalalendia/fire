-- Immutable scenario versions. A saved calculation is evidence of a
-- hypothetical result, not a financial object or an executable instruction.
CREATE TABLE financial_situation_scenarios (
    profile_id uuid NOT NULL,
    situation_id uuid NOT NULL,
    id uuid NOT NULL,
    revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 32),
    situation_revision bigint NOT NULL,
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    as_of date NOT NULL,
    through date NOT NULL CHECK (through>=as_of),
    calculation_version text NOT NULL,
    baseline_token text NOT NULL CHECK (baseline_token ~ '^[0-9a-f]{64}$'),
    assumptions jsonb NOT NULL,
    result jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id,situation_id,id,revision),
    FOREIGN KEY (profile_id,situation_id,situation_revision)
        REFERENCES financial_situation_revisions(profile_id,situation_id,revision)
        ON DELETE CASCADE
);
