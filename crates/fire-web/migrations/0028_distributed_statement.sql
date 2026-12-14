CREATE TABLE distributed_statement_payments (
    profile_id uuid NOT NULL,
    loan_id uuid NOT NULL,
    external_id text COLLATE "C" NOT NULL CHECK (octet_length(external_id) BETWEEN 1 AND 128),
    source_ref text NOT NULL CHECK (length(source_ref) BETWEEN 1 AND 120),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, loan_id, external_id),
    FOREIGN KEY (profile_id, loan_id)
        REFERENCES distributed_loans(profile_id, id) ON DELETE CASCADE
);

CREATE TABLE distributed_statement_matches (
    profile_id uuid NOT NULL,
    loan_id uuid NOT NULL,
    revision bigint NOT NULL,
    external_id text COLLATE "C" NOT NULL,
    payment_index integer NOT NULL CHECK (payment_index >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, loan_id, revision, external_id),
    UNIQUE (profile_id, loan_id, revision, payment_index),
    FOREIGN KEY (profile_id, loan_id, external_id)
        REFERENCES distributed_statement_payments(profile_id, loan_id, external_id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, loan_id, revision)
        REFERENCES distributed_loan_revisions(profile_id, loan_id, revision) ON DELETE CASCADE
);
