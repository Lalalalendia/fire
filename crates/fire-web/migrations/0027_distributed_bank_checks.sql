CREATE TABLE distributed_loan_bank_checks (
    profile_id uuid NOT NULL,
    loan_id uuid NOT NULL,
    revision bigint NOT NULL,
    id uuid NOT NULL,
    source_ref text NOT NULL CHECK (length(source_ref) BETWEEN 1 AND 120),
    check_version text NOT NULL,
    comparison jsonb NOT NULL CHECK (jsonb_typeof(comparison) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, loan_id, revision, id),
    FOREIGN KEY (profile_id, loan_id, revision)
        REFERENCES distributed_loan_revisions(profile_id, loan_id, revision) ON DELETE CASCADE
);
