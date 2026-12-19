-- Share existing accounting guards, without broadening the manual cancellation path.
CREATE FUNCTION journal_operation_unencumbered(p_profile uuid, p_operation uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT NOT (
        import_operation_reversed(p_profile,p_operation)
        OR EXISTS(SELECT 1 FROM import_batch_operations WHERE profile_id=p_profile AND operation_id=p_operation)
        OR EXISTS(SELECT 1 FROM plan_matches WHERE profile_id=p_profile AND operation_id=p_operation)
        OR EXISTS(SELECT 1 FROM portfolio_ledger_links WHERE profile_id=p_profile AND operation_id=p_operation)
        OR EXISTS(SELECT 1 FROM savings_interest_links WHERE profile_id=p_profile AND operation_id=p_operation)
        OR EXISTS(SELECT 1 FROM financial_object_actuals WHERE profile_id=p_profile AND operation_id=p_operation)
        OR EXISTS(SELECT 1 FROM financial_movement_corrections WHERE profile_id=p_profile AND operation_id=p_operation)
        OR EXISTS(SELECT 1 FROM portfolio_trade_postings WHERE profile_id=p_profile
            AND (operation_id=p_operation OR reversal_operation_id=p_operation))
        OR EXISTS(SELECT 1 FROM distributed_cash_matches WHERE profile_id=p_profile
            AND operation_id=p_operation AND revoked_at IS NULL)
    );
$$;

CREATE OR REPLACE FUNCTION journal_operation_can_reverse(p_profile uuid, p_operation uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT journal_operation_unencumbered(p_profile,p_operation)
        AND NOT EXISTS(SELECT 1 FROM exchange_operations WHERE profile_id=p_profile AND operation_id=p_operation)
        AND NOT EXISTS(SELECT 1 FROM ledger_entries e JOIN ledger_accounts a
            ON a.profile_id=e.profile_id AND a.id=e.account_id
            WHERE e.profile_id=p_profile AND e.operation_id=p_operation AND a.system_key IS NOT NULL);
$$;

-- Only a previously recorded, exact exchange transfer is reversible across system
-- accounts. A synthetic general-ledger entry remains excluded from the manual path.
CREATE FUNCTION exchange_operation_can_reverse(p_profile uuid, p_operation uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT journal_operation_unencumbered(p_profile,p_operation) AND EXISTS (
        SELECT 1 FROM exchange_operations x
        JOIN ledger_entries e ON e.profile_id=x.profile_id AND e.operation_id=x.operation_id
        JOIN ledger_accounts a ON a.profile_id=e.profile_id AND a.id=e.account_id AND a.currency=e.currency
        WHERE x.profile_id=p_profile AND x.operation_id=p_operation
          AND x.paid_currency<>x.received_currency
        GROUP BY x.paid_amount,x.received_amount,x.fee,x.paid_currency,x.received_currency
        HAVING count(*)=CASE WHEN x.fee=0 THEN 4 ELSE 5 END
           AND count(*) FILTER(WHERE e.currency=x.paid_currency AND a.system_key IS NULL
               AND a.kind='cash' AND e.amount=-(x.paid_amount+x.fee))=1
           AND count(*) FILTER(WHERE e.currency=x.received_currency AND a.system_key IS NULL
               AND a.kind='cash' AND e.amount=x.received_amount)=1
           AND count(*) FILTER(WHERE e.currency=x.paid_currency AND a.system_key='fx_clearing'
               AND a.kind='equity' AND e.amount=x.paid_amount)=1
           AND count(*) FILTER(WHERE e.currency=x.received_currency AND a.system_key='fx_clearing'
               AND a.kind='equity' AND e.amount=-x.received_amount)=1
           AND count(*) FILTER(WHERE e.currency=x.paid_currency AND a.system_key='fx_fee'
               AND a.kind='expense' AND e.amount=x.fee)=CASE WHEN x.fee=0 THEN 0 ELSE 1 END
    );
$$;
