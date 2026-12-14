CREATE TABLE distributed_loan_access (
    id uuid PRIMARY KEY,
    profile_id uuid NOT NULL,
    loan_id uuid NOT NULL,
    person_id uuid NOT NULL,
    recipient_profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    share_label text NOT NULL CHECK (length(share_label) BETWEEN 1 AND 120),
    invite_hash bytea UNIQUE CHECK (octet_length(invite_hash) = 32),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
    accepted_at timestamptz,
    revoked_at timestamptz,
    CHECK (profile_id <> recipient_profile_id),
    CHECK ((invite_hash IS NOT NULL) = (accepted_at IS NULL AND revoked_at IS NULL)),
    FOREIGN KEY (profile_id, loan_id, person_id)
        REFERENCES distributed_loan_people(profile_id, loan_id, person_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX distributed_loan_access_person
    ON distributed_loan_access(profile_id, loan_id, person_id) WHERE revoked_at IS NULL;

CREATE UNIQUE INDEX distributed_loan_access_recipient
    ON distributed_loan_access(profile_id, loan_id, recipient_profile_id) WHERE revoked_at IS NULL;

CREATE INDEX distributed_loan_access_inbox
    ON distributed_loan_access(recipient_profile_id, id)
    WHERE accepted_at IS NOT NULL AND revoked_at IS NULL;
