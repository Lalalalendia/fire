ALTER TABLE ledger_accounts ADD COLUMN person_id uuid;
ALTER TABLE ledger_accounts ADD CONSTRAINT ledger_account_person
    FOREIGN KEY (profile_id, person_id) REFERENCES financial_people(profile_id, id);

CREATE TABLE financial_object_actuals (
    profile_id uuid NOT NULL,
    object_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    cash_account_id uuid NOT NULL,
    person_id uuid NOT NULL,
    PRIMARY KEY (profile_id, operation_id),
    FOREIGN KEY (profile_id, object_id) REFERENCES financial_objects(profile_id, id),
    FOREIGN KEY (profile_id, operation_id, cash_account_id)
        REFERENCES ledger_entries(profile_id, operation_id, account_id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, person_id) REFERENCES financial_people(profile_id, id)
);
CREATE INDEX object_actuals_object ON financial_object_actuals(profile_id, object_id);

CREATE TABLE financial_object_plans (
    profile_id uuid NOT NULL,
    object_id uuid NOT NULL,
    plan_id uuid NOT NULL,
    person_id uuid NOT NULL,
    PRIMARY KEY (profile_id, plan_id),
    FOREIGN KEY (profile_id, object_id) REFERENCES financial_objects(profile_id, id),
    FOREIGN KEY (profile_id, plan_id) REFERENCES planned_movements(profile_id, id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, person_id) REFERENCES financial_people(profile_id, id)
);
CREATE INDEX object_plans_object ON financial_object_plans(profile_id, object_id);
