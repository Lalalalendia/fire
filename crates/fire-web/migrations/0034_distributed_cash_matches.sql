-- Immutable evidence of the user's explicit association of a distributed
-- cash event and an existing journal cash leg. Revocation is auditable.
-- Ledger rows may be corrected or removed; do not cascade away evidence.
CREATE TABLE distributed_cash_matches (
    profile_id uuid NOT NULL,
    loan_id uuid NOT NULL,
    revision bigint NOT NULL,
    id uuid NOT NULL,
    event_key text COLLATE "C" NOT NULL CHECK (length(event_key) BETWEEN 1 AND 160),
    operation_id uuid NOT NULL,
    account_id uuid NOT NULL,
    expected_on date NOT NULL,
    expected_amount numeric(15,2) NOT NULL CHECK (expected_amount<>0),
    currency text NOT NULL CHECK (currency IN ('RUB','BYN','KZT','USD','EUR')),
    confirmed_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    PRIMARY KEY (profile_id,loan_id,revision,id),
    FOREIGN KEY (profile_id,loan_id,revision)
        REFERENCES distributed_loan_revisions(profile_id,loan_id,revision) ON DELETE CASCADE
);

CREATE UNIQUE INDEX distributed_cash_match_event
    ON distributed_cash_matches(profile_id,loan_id,revision,event_key) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX distributed_cash_match_leg
    ON distributed_cash_matches(profile_id,loan_id,revision,operation_id,account_id) WHERE revoked_at IS NULL;
CREATE INDEX distributed_cash_match_reservation
    ON distributed_cash_matches(profile_id,operation_id,account_id) WHERE revoked_at IS NULL;

-- Only the legal borrower's external cash leg is eligible. A transfer
-- between two accounts belonging to that same person is not a receipt
-- from a participant or a payment to the bank.
CREATE VIEW distributed_cash_eligible_legs AS
SELECT op.profile_id,op.id AS operation_id,e.account_id,op.happened_on,e.amount,e.currency,
    coalesce(a.person_id,a.profile_id) AS borrower_id,op.label AS operation_label,a.label AS account_label
FROM ledger_operations op
JOIN ledger_entries e ON e.profile_id=op.profile_id AND e.operation_id=op.id
JOIN ledger_accounts a ON a.profile_id=e.profile_id AND a.id=e.account_id AND a.kind='cash'
WHERE NOT import_operation_reversed(op.profile_id,op.id)
  AND NOT EXISTS(SELECT 1 FROM portfolio_trade_postings t
      WHERE t.profile_id=op.profile_id AND (t.operation_id=op.id OR t.reversal_operation_id=op.id))
  AND NOT EXISTS(SELECT 1 FROM portfolio_ledger_links t
      WHERE t.profile_id=op.profile_id AND t.operation_id=op.id)
  AND NOT EXISTS(SELECT 1 FROM savings_interest_links t
      WHERE t.profile_id=op.profile_id AND t.operation_id=op.id)
  AND NOT EXISTS(SELECT 1 FROM ledger_entries opposite
      JOIN ledger_accounts other ON other.profile_id=opposite.profile_id
        AND other.id=opposite.account_id AND other.kind='cash'
      WHERE opposite.profile_id=op.profile_id AND opposite.operation_id=op.id
        AND opposite.account_id<>e.account_id
        AND coalesce(other.person_id,other.profile_id)=coalesce(a.person_id,a.profile_id)
        AND sign(opposite.amount)<>sign(e.amount));

CREATE VIEW distributed_cash_match_status AS
SELECT m.*,coalesce(m.revoked_at IS NULL AND e.operation_id IS NOT NULL
    AND e.happened_on=m.expected_on AND e.amount=m.expected_amount AND e.currency=m.currency
    AND e.borrower_id=d.borrower_id,false) AS valid,
    e.operation_label,e.account_label
FROM distributed_cash_matches m
JOIN distributed_loans d ON d.profile_id=m.profile_id AND d.id=m.loan_id
LEFT JOIN distributed_cash_eligible_legs e ON e.profile_id=m.profile_id
    AND e.operation_id=m.operation_id AND e.account_id=m.account_id;
