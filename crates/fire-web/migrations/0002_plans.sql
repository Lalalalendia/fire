CREATE TABLE planned_movements (
    profile_id uuid NOT NULL,
    id uuid NOT NULL,
    account_id uuid NOT NULL,
    due_on date NOT NULL,
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    amount numeric(15, 2) NOT NULL CHECK (amount <> 0),
    PRIMARY KEY (profile_id, id),
    FOREIGN KEY (profile_id, account_id) REFERENCES ledger_accounts(profile_id, id)
);
CREATE INDEX planned_movements_date ON planned_movements (profile_id, due_on);

CREATE TABLE plan_matches (
    profile_id uuid NOT NULL,
    plan_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    amount numeric(15, 2) NOT NULL CHECK (amount > 0),
    PRIMARY KEY (profile_id, plan_id, operation_id),
    FOREIGN KEY (profile_id, plan_id) REFERENCES planned_movements(profile_id, id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, operation_id) REFERENCES ledger_operations(profile_id, id) ON DELETE CASCADE
);
CREATE INDEX plan_matches_operation ON plan_matches (profile_id, operation_id);
