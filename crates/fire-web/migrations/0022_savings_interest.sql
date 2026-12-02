-- A classification of an existing receipt, not a financial posting.
CREATE TABLE savings_interest_links (
    profile_id uuid NOT NULL,
    object_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    account_id uuid NOT NULL,
    period_end date NOT NULL,
    linked_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, operation_id),
    FOREIGN KEY (profile_id, object_id) REFERENCES financial_objects(profile_id,id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, operation_id, account_id)
        REFERENCES ledger_entries(profile_id,operation_id,account_id),
    CHECK (period_end = (date_trunc('month', period_end::timestamp) + interval '1 month - 1 day')::date)
);
CREATE INDEX savings_interest_links_object ON savings_interest_links(profile_id,object_id,period_end);
