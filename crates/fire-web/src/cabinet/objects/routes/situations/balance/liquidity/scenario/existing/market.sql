WITH members AS (
    SELECT object_id FROM financial_situation_members
    WHERE profile_id=$1 AND situation_id=$2 AND revision=$3
      AND object_id IS NOT NULL AND valid_from<=$4
      AND (valid_until IS NULL OR valid_until>$5)
)
SELECT o.id,o.label,p.revision,o.revision AS object_revision,
    p.id AS portfolio_id,p.input,b.cash_account_id AS account_id,b.broker_account,b.currency,
    ml.margin_id,mo.revision AS margin_revision,mv.amount AS margin_value,
    mo.settings->'terms' AS margin_terms
FROM members m
JOIN financial_objects o ON o.profile_id=$1 AND o.id=m.object_id
JOIN financial_portfolio_objects po ON po.profile_id=$1 AND po.object_id=o.id
JOIN private_portfolios p ON p.profile_id=$1 AND p.id=po.portfolio_id
JOIN portfolio_cash_accounts b ON b.profile_id=$1 AND b.portfolio_id=p.id
JOIN LATERAL (
    SELECT revision,contract_person_id,flow_person_id FROM financial_ownership_sets
    WHERE profile_id=$1 AND object_id=o.id AND effective_on<=$4
    ORDER BY effective_on DESC,revision DESC LIMIT 1
) own ON true
LEFT JOIN financial_margin_links ml ON ml.profile_id=$1 AND ml.portfolio_object_id=o.id
    AND ml.broker_account=b.broker_account AND ml.currency=b.currency
LEFT JOIN financial_objects mo ON mo.profile_id=$1 AND mo.id=ml.margin_id
LEFT JOIN financial_object_valuations mv ON mv.profile_id=$1 AND mv.object_id=ml.margin_id
    AND mv.valued_on=$4 AND mv.currency=b.currency
WHERE o.kind='portfolio' AND NOT o.archived
  AND own.contract_person_id=$6 AND own.flow_person_id=$6
  AND EXISTS(SELECT 1 FROM financial_object_shares sh WHERE sh.profile_id=$1
      AND sh.object_id=o.id AND sh.ownership_revision=own.revision
      AND sh.person_id=$6 AND sh.share_bps=10000)
  AND NOT EXISTS(SELECT 1 FROM financial_ownership_sets future
      WHERE future.profile_id=$1 AND future.object_id=o.id
        AND future.effective_on>$4 AND future.effective_on<=$5)
  AND (SELECT count(*) FROM portfolio_cash_accounts x
      WHERE x.profile_id=$1 AND x.portfolio_id=p.id)=1
  AND NOT EXISTS(SELECT 1 FROM financial_margin_links other
      WHERE other.profile_id=$1 AND other.portfolio_object_id=o.id
        AND other.margin_id IS DISTINCT FROM ml.margin_id)
  AND (ml.margin_id IS NULL OR (NOT mo.archived AND mo.kind='margin'
      AND mo.settings->>'type'='margin' AND mv.amount IS NOT NULL
      AND EXISTS(SELECT 1 FROM members x WHERE x.object_id=ml.margin_id)))
  AND NOT EXISTS(
      SELECT 1 FROM jsonb_array_elements(p.input->'trades') WITH ORDINALITY t(value,ord)
      WHERE NOT EXISTS(SELECT 1 FROM portfolio_ledger_links l
          JOIN ledger_operations op ON op.profile_id=l.profile_id AND op.id=l.operation_id
          WHERE l.profile_id=$1 AND l.portfolio_id=p.id
            AND l.trade_index=t.ord-1 AND l.trade=t.value
            AND l.cash_account_id=b.cash_account_id AND op.happened_on<=$4)
  )
  AND NOT EXISTS(SELECT 1 FROM financial_object_actuals a
      JOIN ledger_operations op ON op.profile_id=a.profile_id AND op.id=a.operation_id
      WHERE a.profile_id=$1 AND (a.object_id=o.id OR a.object_id=ml.margin_id)
        AND op.happened_on>$4 AND op.happened_on<=$5)
  AND NOT EXISTS(SELECT 1 FROM financial_object_plans l
      JOIN planned_movements pm ON pm.profile_id=l.profile_id AND pm.id=l.plan_id
      WHERE l.profile_id=$1 AND pm.due_on<=$5
        AND (((l.object_id=o.id OR l.object_id=ml.margin_id) AND pm.account_id<>b.cash_account_id)
            OR (pm.account_id=b.cash_account_id AND l.object_id<>o.id
                AND l.object_id IS DISTINCT FROM ml.margin_id))
        AND abs(pm.amount)>coalesce((
            SELECT sum(x.amount) FROM plan_matches x JOIN ledger_operations op
              ON op.profile_id=x.profile_id AND op.id=x.operation_id
            WHERE x.profile_id=$1 AND x.plan_id=pm.id AND op.happened_on<=$4),0))
  AND NOT EXISTS(SELECT 1 FROM financial_situation_links l
      JOIN financial_situations s ON s.profile_id=l.profile_id AND s.id=l.situation_id
      WHERE l.profile_id=$1 AND l.kind='collateral'
        AND (l.revision=s.revision OR (l.situation_id=$2 AND l.revision=$3))
        AND l.valid_from<=$5 AND (l.valid_until IS NULL OR l.valid_until>$4)
        AND ((l.from_kind='object' AND l.from_id=o.id)
          OR (l.to_kind='object' AND l.to_id=o.id))
        AND NOT (l.from_kind='object' AND l.from_id=o.id
          AND l.to_kind='object' AND ml.margin_id IS NOT NULL AND l.to_id=ml.margin_id))
ORDER BY o.id
