ALTER TABLE financial_object_plans ADD COLUMN generated boolean NOT NULL DEFAULT false;

CREATE TABLE financial_schedule_bindings (
    profile_id uuid NOT NULL,
    object_id uuid NOT NULL,
    account_id uuid NOT NULL,
    starts_on date NOT NULL,
    PRIMARY KEY (profile_id, object_id),
    FOREIGN KEY (profile_id, object_id) REFERENCES financial_objects(profile_id, id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, account_id) REFERENCES ledger_accounts(profile_id, id)
);
