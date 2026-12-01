CREATE TABLE financial_cash_objects (
    profile_id uuid NOT NULL,
    object_id uuid NOT NULL,
    account_id uuid NOT NULL,
    linked_on date NOT NULL,
    PRIMARY KEY (profile_id, object_id),
    UNIQUE (profile_id, account_id),
    FOREIGN KEY (profile_id, object_id) REFERENCES financial_objects(profile_id, id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, account_id) REFERENCES ledger_accounts(profile_id, id)
);

CREATE INDEX ledger_entries_account ON ledger_entries (profile_id, account_id);
