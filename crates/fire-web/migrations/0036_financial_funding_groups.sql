-- Analytical group revisions refer to the exact versioned situation member.
-- Neither table is a debt, a valuation or a ledger movement.
CREATE TABLE financial_funding_group_versions (
    profile_id uuid NOT NULL,
    situation_id uuid NOT NULL,
    id uuid NOT NULL,
    revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 32),
    situation_revision bigint NOT NULL,
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    description text NOT NULL CHECK (length(description) <= 2000),
    archived boolean NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id,situation_id,id,revision),
    UNIQUE (profile_id,situation_id,id,revision,situation_revision),
    FOREIGN KEY (profile_id,situation_id,situation_revision)
        REFERENCES financial_situation_revisions(profile_id,situation_id,revision)
        ON DELETE CASCADE
);

CREATE TABLE financial_funding_group_members (
    profile_id uuid NOT NULL,
    situation_id uuid NOT NULL,
    group_id uuid NOT NULL,
    group_revision bigint NOT NULL,
    situation_revision bigint NOT NULL,
    object_id uuid NOT NULL,
    role text NOT NULL CHECK (role IN ('contract','asset')),
    member_kind text GENERATED ALWAYS AS ('object'::text) STORED,
    fees jsonb NOT NULL CHECK (jsonb_typeof(fees)='array'),
    fees_complete boolean NOT NULL,
    CHECK (role='contract' OR (fees='[]'::jsonb AND NOT fees_complete)),
    PRIMARY KEY (profile_id,situation_id,group_id,group_revision,object_id),
    FOREIGN KEY (profile_id,situation_id,group_id,group_revision,situation_revision)
        REFERENCES financial_funding_group_versions(profile_id,situation_id,id,revision,situation_revision)
        ON DELETE CASCADE,
    FOREIGN KEY (profile_id,situation_id,situation_revision,member_kind,object_id)
        REFERENCES financial_situation_members(profile_id,situation_id,revision,kind,member_id)
        ON DELETE CASCADE
);
