-- A positive balance movement is not necessarily interest. Only an explicit
-- plan for this exact savings source can replace its projected interest.
ALTER TABLE planned_movements
    ADD COLUMN savings_interest_for uuid,
    ADD CONSTRAINT savings_interest_positive CHECK (savings_interest_for IS NULL OR amount > 0),
    ADD CONSTRAINT savings_interest_source FOREIGN KEY(profile_id,savings_interest_for)
        REFERENCES ledger_accounts(profile_id,id);

CREATE UNIQUE INDEX planned_savings_interest_per_day
ON planned_movements(profile_id,savings_interest_for,due_on)
WHERE savings_interest_for IS NOT NULL;
