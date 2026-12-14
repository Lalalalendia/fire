SELECT o.id,o.kind,o.label,o.revision,v.amount,v.currency,o.settings,b.account_id AS binding_account,
    EXISTS(SELECT 1 FROM financial_situation_links l
        JOIN financial_situations s ON s.profile_id=l.profile_id AND s.id=l.situation_id
        WHERE l.profile_id=$1 AND l.kind='collateral'
          AND (l.revision=s.revision OR (l.situation_id=$2 AND l.revision=$3))
          AND l.valid_from<=$5 AND (l.valid_until IS NULL OR l.valid_until>$4)
          AND ((l.from_kind='object' AND l.from_id=o.id) OR (l.to_kind='object' AND l.to_id=o.id))
    ) AS collateral,
    EXISTS(SELECT 1 FROM financial_object_actuals a JOIN ledger_operations op
        ON op.profile_id=a.profile_id AND op.id=a.operation_id
        WHERE a.profile_id=$1 AND a.object_id=o.id AND op.happened_on>$4 AND op.happened_on<=$5
    ) AS future_actuals,
    coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'account_id',p.account_id,
        'due_on',p.due_on,'amount',p.amount::text,'generated',l.generated,
        'matched_at_fact',coalesce(m.at_fact,0)::text,'matched_total',coalesce(m.total,0)::text)
        ORDER BY p.due_on,p.id)
      FROM financial_object_plans l JOIN planned_movements p
        ON p.profile_id=l.profile_id AND p.id=l.plan_id
      LEFT JOIN LATERAL (
          SELECT sum(pm.amount) FILTER (WHERE op.happened_on<=$4) AS at_fact,
              sum(pm.amount) AS total
          FROM plan_matches pm JOIN ledger_operations op
            ON op.profile_id=pm.profile_id AND op.id=pm.operation_id
          WHERE pm.profile_id=p.profile_id AND pm.plan_id=p.id
      ) m ON true
      WHERE l.profile_id=$1 AND l.object_id=o.id AND p.due_on<=$5
    ),'[]'::jsonb) AS linked_plans
FROM financial_situation_members m
JOIN financial_objects o ON o.profile_id=m.profile_id AND o.id=m.object_id
JOIN financial_object_valuations v ON v.profile_id=o.profile_id AND v.object_id=o.id AND v.valued_on=$4
JOIN LATERAL (
    SELECT revision,contract_person_id FROM financial_ownership_sets
    WHERE profile_id=o.profile_id AND object_id=o.id AND effective_on<=$4
    ORDER BY effective_on DESC,revision DESC LIMIT 1
) own ON true
LEFT JOIN financial_schedule_bindings b ON b.profile_id=o.profile_id AND b.object_id=o.id
WHERE m.profile_id=$1 AND m.situation_id=$2 AND m.revision=$3
  AND m.valid_from<=$4 AND (m.valid_until IS NULL OR m.valid_until>$5)
  AND NOT o.archived AND own.contract_person_id=$6
  AND EXISTS(SELECT 1 FROM financial_object_shares sh
      WHERE sh.profile_id=o.profile_id AND sh.object_id=o.id AND sh.ownership_revision=own.revision
        AND sh.person_id=$6 AND sh.share_bps=10000)
  AND NOT EXISTS(SELECT 1 FROM financial_ownership_sets future
      WHERE future.profile_id=o.profile_id AND future.object_id=o.id
        AND future.effective_on>$4 AND future.effective_on<=$5)
  AND (o.kind='property' OR (o.kind IN ('loan','mortgage') AND o.settings->>'type'='dated_loan'
      AND NOT EXISTS(SELECT 1 FROM distributed_loan_contracts d
          WHERE d.profile_id=o.profile_id AND d.bank_object_id=o.id)))
ORDER BY o.id
