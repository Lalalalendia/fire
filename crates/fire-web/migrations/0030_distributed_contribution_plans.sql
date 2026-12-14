CREATE TABLE distributed_contribution_plans (
    profile_id uuid NOT NULL,
    loan_id uuid NOT NULL,
    plan_revision bigint NOT NULL CHECK (plan_revision > 0),
    financial_revision bigint NOT NULL CHECK (financial_revision > 0),
    plan jsonb NOT NULL CHECK (jsonb_typeof(plan) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, loan_id, plan_revision),
    FOREIGN KEY (profile_id, loan_id, financial_revision)
        REFERENCES distributed_loan_revisions(profile_id, loan_id, revision) ON DELETE CASCADE
);
