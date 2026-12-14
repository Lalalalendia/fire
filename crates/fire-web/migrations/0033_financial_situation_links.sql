CREATE TABLE financial_situation_links (
    profile_id uuid NOT NULL,
    situation_id uuid NOT NULL,
    revision bigint NOT NULL,
    id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN (
        'collateral','finances','allocates_to','repays','transfer','refinances'
    )),
    from_kind text NOT NULL,
    from_id uuid NOT NULL,
    to_kind text NOT NULL,
    to_id uuid NOT NULL,
    valid_from date NOT NULL,
    valid_until date CHECK (valid_until IS NULL OR valid_until > valid_from),
    note text NOT NULL CHECK (length(note) <= 500),
    PRIMARY KEY (profile_id,situation_id,revision,id),
    UNIQUE (profile_id,situation_id,revision,kind,from_kind,from_id,to_kind,to_id),
    CHECK ((from_kind,from_id) <> (to_kind,to_id)),
    FOREIGN KEY (profile_id,situation_id,revision,from_kind,from_id)
        REFERENCES financial_situation_members(profile_id,situation_id,revision,kind,member_id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id,situation_id,revision,to_kind,to_id)
        REFERENCES financial_situation_members(profile_id,situation_id,revision,kind,member_id) ON DELETE CASCADE
);
