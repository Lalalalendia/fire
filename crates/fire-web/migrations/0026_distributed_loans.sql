CREATE TABLE distributed_loans (
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    id uuid NOT NULL,
    bank_object_id uuid NOT NULL,
    borrower_id uuid NOT NULL,
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, id),
    UNIQUE (profile_id, bank_object_id),
    FOREIGN KEY (profile_id, bank_object_id) REFERENCES financial_objects(profile_id, id),
    FOREIGN KEY (profile_id, borrower_id) REFERENCES financial_people(profile_id, id)
);

CREATE TABLE distributed_loan_people (
    profile_id uuid NOT NULL,
    loan_id uuid NOT NULL,
    person_id uuid NOT NULL,
    PRIMARY KEY (profile_id, loan_id, person_id),
    FOREIGN KEY (profile_id, loan_id) REFERENCES distributed_loans(profile_id, id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, person_id) REFERENCES financial_people(profile_id, id)
);

CREATE TABLE distributed_loan_revisions (
    profile_id uuid NOT NULL,
    loan_id uuid NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    calculation_version text NOT NULL,
    terms jsonb NOT NULL CHECK (jsonb_typeof(terms) = 'object'),
    result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, loan_id, revision),
    FOREIGN KEY (profile_id, loan_id) REFERENCES distributed_loans(profile_id, id) ON DELETE CASCADE
);

ALTER TABLE distributed_loans
    ADD CONSTRAINT distributed_loan_current_revision
    FOREIGN KEY (profile_id, id, revision)
    REFERENCES distributed_loan_revisions(profile_id, loan_id, revision)
    DEFERRABLE INITIALLY DEFERRED;
