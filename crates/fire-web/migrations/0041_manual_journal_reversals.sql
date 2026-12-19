-- Journal cancellations retain the original dated record and opposite entries.
CREATE TABLE manual_journal_reversals (
    profile_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    reversal_operation_id uuid NOT NULL,
    PRIMARY KEY (profile_id, operation_id),
    UNIQUE (profile_id, reversal_operation_id),
    FOREIGN KEY (profile_id, operation_id) REFERENCES ledger_operations(profile_id, id),
    FOREIGN KEY (profile_id, reversal_operation_id) REFERENCES ledger_operations(profile_id, id),
    CHECK (operation_id <> reversal_operation_id)
);

CREATE INDEX ledger_operations_journal_order
    ON ledger_operations (profile_id, happened_on DESC, created_at DESC, id DESC);

-- The existing association guards and borrower reconciliation use this
-- predicate. Include manual cancellations without changing published SQL.
CREATE OR REPLACE FUNCTION import_operation_reversed(p_profile uuid, p_operation uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM import_batch_operations
        WHERE profile_id=p_profile AND reversal_operation_id IS NOT NULL
          AND (operation_id=p_operation OR reversal_operation_id=p_operation)
    ) OR EXISTS (
        SELECT 1 FROM manual_journal_reversals WHERE profile_id=p_profile
          AND (operation_id=p_operation OR reversal_operation_id=p_operation)
    );
$$;

CREATE FUNCTION journal_operation_can_reverse(p_profile uuid, p_operation uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT NOT (
        import_operation_reversed(p_profile,p_operation)
        OR EXISTS(SELECT 1 FROM import_batch_operations WHERE profile_id=p_profile AND operation_id=p_operation)
        OR EXISTS(SELECT 1 FROM plan_matches WHERE profile_id=p_profile AND operation_id=p_operation)
        OR EXISTS(SELECT 1 FROM portfolio_ledger_links WHERE profile_id=p_profile AND operation_id=p_operation)
        OR EXISTS(SELECT 1 FROM savings_interest_links WHERE profile_id=p_profile AND operation_id=p_operation)
        OR EXISTS(SELECT 1 FROM financial_object_actuals WHERE profile_id=p_profile AND operation_id=p_operation)
        OR EXISTS(SELECT 1 FROM financial_movement_corrections WHERE profile_id=p_profile AND operation_id=p_operation)
        OR EXISTS(SELECT 1 FROM exchange_operations WHERE profile_id=p_profile AND operation_id=p_operation)
        OR EXISTS(SELECT 1 FROM portfolio_trade_postings WHERE profile_id=p_profile
            AND (operation_id=p_operation OR reversal_operation_id=p_operation))
        OR EXISTS(SELECT 1 FROM distributed_cash_matches WHERE profile_id=p_profile
            AND operation_id=p_operation AND revoked_at IS NULL)
        OR EXISTS(SELECT 1 FROM ledger_entries e JOIN ledger_accounts a
            ON a.profile_id=e.profile_id AND a.id=e.account_id
            WHERE e.profile_id=p_profile AND e.operation_id=p_operation AND a.system_key IS NOT NULL)
    );
$$;
