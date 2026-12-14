SELECT d.id,d.label,d.revision,r.terms,
    coalesce((SELECT jsonb_object_agg(p.id::text,p.label ORDER BY p.id)
      FROM distributed_loan_people l JOIN financial_people p
        ON p.profile_id=l.profile_id AND p.id=l.person_id
      WHERE l.profile_id=d.profile_id AND l.loan_id=d.id
    ),'{}'::jsonb) AS people,
    EXISTS(SELECT 1 FROM distributed_loan_contracts c
        JOIN financial_object_actuals a ON a.profile_id=c.profile_id AND a.object_id=c.bank_object_id
        JOIN ledger_operations op ON op.profile_id=a.profile_id AND op.id=a.operation_id
        WHERE c.profile_id=d.profile_id AND c.loan_id=d.id
          AND op.happened_on>$4 AND op.happened_on<=$5) AS future_actuals,
    coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'due_on',p.due_on,
        'amount',p.amount::text,'matched_at_fact',coalesce(m.at_fact,0)::text,
        'matched_total',coalesce(m.total,0)::text) ORDER BY p.due_on,p.id)
      FROM distributed_loan_contracts c JOIN financial_object_plans l
        ON l.profile_id=c.profile_id AND l.object_id=c.bank_object_id
      JOIN planned_movements p ON p.profile_id=l.profile_id AND p.id=l.plan_id
      LEFT JOIN LATERAL (
          SELECT sum(pm.amount) FILTER (WHERE op.happened_on<=$4) AS at_fact,
              sum(pm.amount) AS total
          FROM plan_matches pm JOIN ledger_operations op
            ON op.profile_id=pm.profile_id AND op.id=pm.operation_id
          WHERE pm.profile_id=p.profile_id AND pm.plan_id=p.id
      ) m ON true
      WHERE c.profile_id=d.profile_id AND c.loan_id=d.id AND p.due_on<=$5
    ),'[]'::jsonb) AS linked_plans
FROM financial_situation_members m
JOIN distributed_loans d ON d.profile_id=m.profile_id AND d.id=m.distributed_loan_id
JOIN distributed_loan_revisions r ON r.profile_id=d.profile_id AND r.loan_id=d.id
    AND r.revision=d.revision
WHERE m.profile_id=$1 AND m.situation_id=$2 AND m.revision=$3
  AND m.valid_from<=$4 AND (m.valid_until IS NULL OR m.valid_until>$5)
  AND d.borrower_id=$6
  AND (r.terms->'owner'->'loan'->>'as_of')::date=$4
ORDER BY d.id
