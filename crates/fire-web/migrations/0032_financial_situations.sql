-- A situation is a versioned composition of existing profile-owned records.
-- It owns no product balances and does not create financial postings.
CREATE TABLE financial_situations (
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    id uuid NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id,id)
);

CREATE TABLE financial_situation_revisions (
    profile_id uuid NOT NULL,
    situation_id uuid NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    description text NOT NULL CHECK (length(description) <= 2000),
    starts_on date NOT NULL,
    archived boolean NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id,situation_id,revision),
    FOREIGN KEY (profile_id,situation_id)
        REFERENCES financial_situations(profile_id,id) ON DELETE CASCADE
);

ALTER TABLE financial_situations ADD CONSTRAINT financial_situation_current_revision
    FOREIGN KEY (profile_id,id,revision)
    REFERENCES financial_situation_revisions(profile_id,situation_id,revision)
    DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE financial_situation_members (
    profile_id uuid NOT NULL,
    situation_id uuid NOT NULL,
    revision bigint NOT NULL,
    kind text NOT NULL CHECK (kind IN ('object','person','distributed_loan')),
    member_id uuid NOT NULL,
    valid_from date NOT NULL,
    valid_until date CHECK (valid_until IS NULL OR valid_until > valid_from),
    object_id uuid GENERATED ALWAYS AS
        (CASE WHEN kind='object' THEN member_id END) STORED,
    person_id uuid GENERATED ALWAYS AS
        (CASE WHEN kind='person' THEN member_id END) STORED,
    distributed_loan_id uuid GENERATED ALWAYS AS
        (CASE WHEN kind='distributed_loan' THEN member_id END) STORED,
    PRIMARY KEY (profile_id,situation_id,revision,kind,member_id),
    FOREIGN KEY (profile_id,situation_id,revision)
        REFERENCES financial_situation_revisions(profile_id,situation_id,revision) ON DELETE CASCADE,
    FOREIGN KEY (profile_id,object_id) REFERENCES financial_objects(profile_id,id),
    FOREIGN KEY (profile_id,person_id) REFERENCES financial_people(profile_id,id),
    FOREIGN KEY (profile_id,distributed_loan_id) REFERENCES distributed_loans(profile_id,id)
);
