-- Typed references to debt products whose dated amortization may be unknown.
-- The original dated-contract and asset members are unchanged.
CREATE TABLE financial_funding_group_exposures (
    profile_id uuid NOT NULL,
    situation_id uuid NOT NULL,
    group_id uuid NOT NULL,
    group_revision bigint NOT NULL,
    situation_revision bigint NOT NULL,
    member_kind text NOT NULL CHECK (member_kind IN ('object','distributed_loan')),
    member_id uuid NOT NULL,
    PRIMARY KEY (profile_id,situation_id,group_id,group_revision,member_kind,member_id),
    FOREIGN KEY (profile_id,situation_id,group_id,group_revision,situation_revision)
        REFERENCES financial_funding_group_versions(profile_id,situation_id,id,revision,situation_revision)
        ON DELETE CASCADE,
    FOREIGN KEY (profile_id,situation_id,situation_revision,member_kind,member_id)
        REFERENCES financial_situation_members(profile_id,situation_id,revision,kind,member_id)
        ON DELETE CASCADE
);
