-- Parameters: profile, situation, situation revision, from, through,
-- category, cursor date, cursor key. All references are owner-scoped.
-- A timeline is a projection, never a journal or a cash-flow total.
WITH members AS (
    SELECT * FROM financial_situation_members
    WHERE profile_id=$1 AND situation_id=$2 AND revision=$3
      AND valid_from<=$5 AND (valid_until IS NULL OR valid_until>=$4)
), objects AS (
    SELECT m.member_id AS object_id,m.valid_from,m.valid_until,o.kind,o.label,o.revision,o.settings
    FROM members m JOIN financial_objects o ON o.profile_id=$1 AND o.id=m.object_id
), portfolios AS (
    SELECT o.*,p.id AS portfolio_id,p.revision AS portfolio_revision,p.input
    FROM objects o JOIN financial_portfolio_objects b ON b.profile_id=$1 AND b.object_id=o.object_id
    JOIN private_portfolios p ON p.profile_id=$1 AND p.id=b.portfolio_id
), cash_refs AS (
    SELECT o.object_id,c.account_id FROM objects o
    JOIN financial_cash_objects c ON c.profile_id=$1 AND c.object_id=o.object_id
    UNION
    SELECT p.object_id,c.cash_account_id FROM portfolios p
    JOIN portfolio_cash_accounts c ON c.profile_id=$1 AND c.portfolio_id=p.portfolio_id
), plan_refs AS (
    SELECT o.object_id,p.plan_id FROM objects o
    JOIN financial_object_plans p ON p.profile_id=$1 AND p.object_id=o.object_id
    UNION
    SELECT c.object_id,p.id FROM cash_refs c
    JOIN planned_movements p ON p.profile_id=$1 AND p.account_id=c.account_id
), candidate_refs AS (
    SELECT o.object_id,a.operation_id FROM objects o
    JOIN financial_object_actuals a ON a.profile_id=$1 AND a.object_id=o.object_id
    UNION
    SELECT o.object_id,s.operation_id FROM objects o
    JOIN savings_interest_links s ON s.profile_id=$1 AND s.object_id=o.object_id
    UNION
    SELECT c.object_id,e.operation_id FROM cash_refs c
    JOIN ledger_entries e ON e.profile_id=$1 AND e.account_id=c.account_id
    UNION
    SELECT p.object_id,l.operation_id FROM portfolios p
    JOIN portfolio_ledger_links l ON l.profile_id=$1 AND l.portfolio_id=p.portfolio_id
    UNION
    SELECT p.object_id,l.operation_id FROM portfolios p
    JOIN portfolio_trade_postings l ON l.profile_id=$1 AND l.portfolio_id=p.portfolio_id
    UNION
    SELECT p.object_id,l.reversal_operation_id FROM portfolios p
    JOIN portfolio_trade_postings l ON l.profile_id=$1 AND l.portfolio_id=p.portfolio_id
    WHERE l.reversal_operation_id IS NOT NULL
    UNION
    SELECT p.object_id,m.operation_id FROM plan_refs p
    JOIN plan_matches m ON m.profile_id=$1 AND m.plan_id=p.plan_id
), ledger_refs AS (
    SELECT c.operation_id,c.object_id FROM candidate_refs c
    JOIN objects o ON o.object_id=c.object_id
    JOIN ledger_operations op ON op.profile_id=$1 AND op.id=c.operation_id
    WHERE op.happened_on BETWEEN $4 AND $5 AND o.valid_from<=op.happened_on
      AND (o.valid_until IS NULL OR op.happened_on<o.valid_until)
), ledger_ids AS (
    SELECT operation_id,jsonb_agg(object_id ORDER BY object_id) AS object_ids
    FROM ledger_refs GROUP BY operation_id
), plan_ids AS (
    SELECT r.plan_id,jsonb_agg(r.object_id ORDER BY r.object_id) AS object_ids
    FROM plan_refs r JOIN objects o ON o.object_id=r.object_id
    JOIN planned_movements p ON p.profile_id=$1 AND p.id=r.plan_id
    WHERE p.due_on BETWEEN $4 AND $5 AND o.valid_from<=p.due_on
      AND (o.valid_until IS NULL OR p.due_on<o.valid_until)
    GROUP BY r.plan_id
), distributed AS (
    SELECT m.member_id AS loan_id,m.valid_from,m.valid_until,d.label,d.revision,
        r.terms,r.result,r.terms#>'{owner,loan}' AS loan
    FROM members m JOIN distributed_loans d ON d.profile_id=$1 AND d.id=m.distributed_loan_id
    JOIN distributed_loan_revisions r ON r.profile_id=$1 AND r.loan_id=d.id AND r.revision=d.revision
), structure_events AS (
    SELECT m.valid_from AS date,'member:'||m.kind||':'||m.member_id||':start' AS key,
        'structure'::text AS category,'member_added'::text AS kind,'situation'::text AS source,
        $2::text AS source_id,$3::bigint AS source_revision,
        'Включение в ситуацию'::text AS label,jsonb_build_object('kind',m.kind,'id',m.member_id) AS data
    FROM members m
    UNION ALL
    SELECT m.valid_until,'member:'||m.kind||':'||m.member_id||':end',
        'structure','member_removed','situation',$2::text,$3,'Исключение из ситуации',
        jsonb_build_object('kind',m.kind,'id',m.member_id)
    FROM members m WHERE m.valid_until IS NOT NULL
    UNION ALL
    SELECT l.valid_from,'link:'||l.id||':start','structure','link_started','situation',
        $2::text,$3,'Начало экономической связи',
        to_jsonb(l)-'profile_id'-'situation_id'-'revision'
    FROM financial_situation_links l WHERE l.profile_id=$1 AND l.situation_id=$2 AND l.revision=$3
    UNION ALL
    SELECT l.valid_until,'link:'||l.id||':end','structure','link_ended','situation',
        $2::text,$3,'Окончание экономической связи',
        to_jsonb(l)-'profile_id'-'situation_id'-'revision'
    FROM financial_situation_links l
    WHERE l.profile_id=$1 AND l.situation_id=$2 AND l.revision=$3 AND l.valid_until IS NOT NULL
), ledger_events AS (
    SELECT op.happened_on AS date,'ledger:'||op.id AS key,
        'ledger'::text AS category,'ledger_operation'::text AS kind,'ledger'::text AS source,
        op.id::text AS source_id,NULL::bigint AS source_revision,op.label,
        jsonb_build_object('object_ids',l.object_ids,
            'entries',(SELECT jsonb_agg(jsonb_build_object('account_id',e.account_id,
                'label',a.label,'account_kind',a.kind,'amount',e.amount::text,'currency',e.currency)
                ORDER BY e.account_id)
                FROM ledger_entries e JOIN ledger_accounts a ON a.profile_id=e.profile_id AND a.id=e.account_id
                WHERE e.profile_id=$1 AND e.operation_id=op.id),
            'portfolio_postings',coalesce((
                SELECT jsonb_agg(jsonb_build_object('portfolio_id',p.portfolio_id,
                    'trade',p.trade,'reversal',p.reversal_operation_id=op.id)
                    ORDER BY p.portfolio_id,p.operation_id)
                FROM portfolio_trade_postings p WHERE p.profile_id=$1
                  AND (p.operation_id=op.id OR p.reversal_operation_id=op.id)
            ),'[]'::jsonb),
            'distributed_cash_matches',coalesce((
                SELECT jsonb_agg(jsonb_build_object('loan_id',m.loan_id,'revision',m.revision,
                    'event_key',m.event_key,'account_id',m.account_id) ORDER BY m.loan_id,m.event_key)
                FROM distributed_cash_match_status m JOIN distributed d ON d.loan_id=m.loan_id
                  AND d.revision=m.revision
                WHERE m.profile_id=$1 AND m.operation_id=op.id AND m.valid
                  AND d.valid_from<=op.happened_on AND (d.valid_until IS NULL OR op.happened_on<d.valid_until)
            ),'[]'::jsonb),
            'portfolio_links',coalesce((
                SELECT jsonb_agg(jsonb_build_object('portfolio_id',p.portfolio_id,'trade',p.trade)
                    ORDER BY p.portfolio_id,p.trade_index)
                FROM portfolio_ledger_links p WHERE p.profile_id=$1 AND p.operation_id=op.id
            ),'[]'::jsonb)) AS data
    FROM ledger_ids l JOIN ledger_operations op ON op.profile_id=$1 AND op.id=l.operation_id
), plan_events AS (
    SELECT p.due_on AS date,'plan:'||p.id AS key,'planned'::text AS category,
        'planned_movement'::text AS kind,'plan'::text AS source,p.id::text AS source_id,
        NULL::bigint AS source_revision,p.label,
        jsonb_build_object('object_ids',r.object_ids,'amount',p.amount::text,'currency',a.currency,
            'remaining',(abs(p.amount)-coalesce((SELECT sum(m.amount) FROM plan_matches m
                WHERE m.profile_id=$1 AND m.plan_id=p.id),0))::text) AS data
    FROM plan_ids r JOIN planned_movements p ON p.profile_id=$1 AND p.id=r.plan_id
    JOIN ledger_accounts a ON a.profile_id=$1 AND a.id=p.account_id
), valuation_events AS (
    SELECT v.valued_on AS date,'valuation:'||o.object_id||':'||v.valued_on AS key,
        'snapshot'::text AS category,'valuation'::text AS kind,'object'::text AS source,
        o.object_id::text AS source_id,o.revision AS source_revision,o.label,
        jsonb_build_object('value',jsonb_build_object('amount',v.amount::text,'currency',v.currency)) AS data
    FROM objects o JOIN eligible_financial_object_valuations v ON v.profile_id=$1 AND v.object_id=o.object_id
    WHERE o.valid_from<=v.valued_on AND (o.valid_until IS NULL OR v.valued_on<o.valid_until)
    UNION ALL
    SELECT w.effective_on,'ownership:'||o.object_id||':'||w.revision,'contract','ownership','object',
        o.object_id::text,o.revision,o.label,
        jsonb_build_object('ownership_revision',w.revision,'contract_person_id',w.contract_person_id,
            'flow_person_id',w.flow_person_id,'shares',(SELECT jsonb_agg(
                jsonb_build_object('person_id',s.person_id,'share_bps',s.share_bps) ORDER BY s.person_id)
                FROM financial_object_shares s WHERE s.profile_id=$1 AND s.object_id=o.object_id
                  AND s.ownership_revision=w.revision))
    FROM objects o JOIN financial_ownership_sets w ON w.profile_id=$1 AND w.object_id=o.object_id
    WHERE o.valid_from<=w.effective_on AND (o.valid_until IS NULL OR w.effective_on<o.valid_until)
), portfolio_events AS (
    SELECT (t.trade->>'date')::date AS date,
        'portfolio:'||p.portfolio_id||':'||p.portfolio_revision||':trade:'||(t.n-1) AS key,
        CASE WHEN (t.trade->>'date')::date>(p.input->>'as_of')::date THEN 'planned'
             WHEN linked.operation_id IS NOT NULL THEN 'evidence' ELSE 'recorded' END AS category,
        'portfolio_trade'::text AS kind,'portfolio'::text AS source,p.object_id::text AS source_id,
        p.portfolio_revision AS source_revision,p.label,
        jsonb_build_object('portfolio_id',p.portfolio_id,'trade_index',t.n-1,'trade',t.trade,
            'linked_operation_id',linked.operation_id) AS data
    FROM portfolios p
    CROSS JOIN LATERAL jsonb_array_elements(p.input->'trades') WITH ORDINALITY t(trade,n)
    LEFT JOIN LATERAL (
        SELECT l.operation_id FROM portfolio_trade_postings l
        WHERE l.profile_id=$1 AND l.portfolio_id=p.portfolio_id AND l.trade_index=t.n-1
          AND l.reversal_operation_id IS NULL
        UNION
        SELECT l.operation_id FROM portfolio_ledger_links l
        WHERE l.profile_id=$1 AND l.portfolio_id=p.portfolio_id AND l.trade_index=t.n-1
        ORDER BY operation_id LIMIT 1
    ) linked ON true
    WHERE p.valid_from<=(t.trade->>'date')::date
      AND (p.valid_until IS NULL OR (t.trade->>'date')::date<p.valid_until)
      AND NOT EXISTS(SELECT 1 FROM ledger_ids l WHERE l.operation_id=linked.operation_id)
    UNION ALL
    SELECT (v.mark->>'date')::date,'portfolio:'||p.portfolio_id||':'||p.portfolio_revision||':mark:'||(v.n-1),
        'snapshot','portfolio_mark','portfolio',p.object_id::text,p.portfolio_revision,p.label,
        jsonb_build_object('portfolio_id',p.portfolio_id,'mark',v.mark)
    FROM portfolios p
    CROSS JOIN LATERAL jsonb_array_elements(p.input->'marks') WITH ORDINALITY v(mark,n)
    WHERE p.valid_from<=(v.mark->>'date')::date
      AND (p.valid_until IS NULL OR (v.mark->>'date')::date<p.valid_until)
), object_model_events AS (
    SELECT x.date,'object:'||o.object_id||':'||o.revision||':'||x.key AS key,
        x.category,x.kind,'object'::text AS source,o.object_id::text AS source_id,
        o.revision AS source_revision,o.label,
        x.data||jsonb_build_object('related_distributed_contract',EXISTS(
            SELECT 1 FROM distributed_loan_contracts c JOIN distributed d ON d.loan_id=c.loan_id
            WHERE c.profile_id=$1 AND c.bank_object_id=o.object_id
              AND d.valid_from<=x.date AND (d.valid_until IS NULL OR x.date<d.valid_until)
        )) AS data
    FROM objects o CROSS JOIN LATERAL (
        SELECT coalesce(o.settings->>'balance_on',o.settings#>>'{terms,start}')::date AS date,
            'opening'::text AS key,'snapshot'::text AS category,'product_opening'::text AS kind,
            jsonb_build_object('value',o.settings#>'{terms,principal}',
                'annual_percent',o.settings#>'{terms,annual_percent}',
                'loan_origin',o.settings->'loan_origin') AS data
        WHERE o.settings->>'type' IN ('loan','dated_loan','deposit')
        UNION ALL
        SELECT (p.event->>'date')::date,'prepayment:'||(p.n-1),
            CASE WHEN p.event->>'status'='recorded' THEN 'recorded' ELSE 'planned' END,
            'loan_prepayment',p.event
        FROM jsonb_array_elements(CASE WHEN o.settings->>'type'='dated_loan'
            THEN NULLIF(o.settings#>'{terms,prepayments}','null'::jsonb) ELSE NULL END) WITH ORDINALITY p(event,n)
        UNION ALL
        SELECT (p.event->>'effective_on')::date,'rate:'||(p.n-1),'contract','rate_change',p.event
        FROM jsonb_array_elements(CASE WHEN o.settings->>'type'='dated_loan'
            THEN NULLIF(o.settings#>'{terms,rate_changes}','null'::jsonb) ELSE NULL END) WITH ORDINALITY p(event,n)
        UNION ALL
        SELECT (p.event->>'date')::date,'margin_balance:'||(p.n-1),'snapshot','margin_balance',p.event
        FROM jsonb_array_elements(CASE WHEN o.settings->>'type'='margin'
            THEN o.settings#>'{terms,balances}' ELSE NULL END) WITH ORDINALITY p(event,n)
        UNION ALL
        SELECT (p.event->>'effective_from')::date,'margin_tariff:'||(p.n-1),'contract','margin_tariff',p.event
        FROM jsonb_array_elements(CASE WHEN o.settings->>'type'='margin'
            THEN o.settings#>'{terms,tariffs}' ELSE NULL END) WITH ORDINALITY p(event,n)
        UNION ALL
        SELECT (o.settings->>'due_on')::date,'minimum_payment','planned','minimum_payment',
            jsonb_build_object('amount',o.settings->'minimum_payment','currency',o.settings->'currency')
        WHERE o.settings->>'type'='manual_debt' AND o.settings->>'minimum_payment' IS NOT NULL
    ) x
    WHERE o.valid_from<=x.date AND (o.valid_until IS NULL OR x.date<o.valid_until)
), distributed_events AS (
    SELECT x.date,'distributed:'||d.loan_id||':'||d.revision||':'||x.key AS key,
        x.category,x.kind,'distributed_loan'::text AS source,d.loan_id::text AS source_id,
        d.revision AS source_revision,d.label,x.data || jsonb_build_object('journal_match',(
            SELECT jsonb_build_object('operation_id',m.operation_id,'account_id',m.account_id,
                'valid',m.valid,'match_id',m.id)
            FROM distributed_cash_match_status m
            WHERE m.profile_id=$1 AND m.loan_id=d.loan_id AND m.revision=d.revision
              AND m.revoked_at IS NULL AND m.event_key=CASE
                WHEN x.kind='bank_payment' THEN 'bank:'||split_part(x.key,':',2)
                WHEN x.kind='refinance' THEN 'fee:'||split_part(x.key,':',2)
                WHEN x.kind IN ('participant_receipt','participant_refund') THEN x.key
              END
        ))
    FROM distributed d CROSS JOIN LATERAL (
        SELECT (d.loan->>'balance_on')::date AS date,'opening'::text AS key,'snapshot'::text AS category,
            'distributed_opening'::text AS kind,
            jsonb_build_object('value',d.loan->'principal','shares',d.loan->'shares',
                'annual_percent',d.loan->'annual_percent') AS data
        UNION ALL
        SELECT (d.loan->>'as_of')::date,'balance','snapshot','distributed_balance',
            jsonb_build_object('bank_principal',d.result#>'{owner,loan,bank_principal}',
                'bank_interest',d.result#>'{owner,loan,bank_interest}',
                'owner_claims',coalesce(d.result#>'{private,remaining_claims}',d.result#>'{owner,owner_claims_total}'),
                'cash_held',d.result->'cash_held')
        UNION ALL
        SELECT (p.event->>'date')::date,'payment:'||(p.n-1),'recorded','bank_payment',
            p.event||jsonb_build_object('payment_index',p.n-1,
                'advances',coalesce((SELECT jsonb_agg(a.event ORDER BY a.n)
                    FROM jsonb_array_elements(d.terms#>'{owner,advances}') WITH ORDINALITY a(event,n)
                    WHERE (a.event->>'bank_payment_index')::bigint=p.n-1),'[]'::jsonb),
                'statement_matches',coalesce((SELECT jsonb_agg(jsonb_build_object(
                    'contract_index',s.contract_index,'external_id',s.external_id) ORDER BY s.contract_index,s.external_id)
                    FROM distributed_statement_matches s WHERE s.profile_id=$1 AND s.loan_id=d.loan_id
                      AND s.revision=d.revision AND s.payment_index=p.n-1),'[]'::jsonb))
        FROM jsonb_array_elements(d.loan->'payments') WITH ORDINALITY p(event,n)
        UNION ALL
        SELECT (p.event->>'date')::date,'cash:'||(p.event->>'id'),'recorded',
            CASE WHEN p.event->>'kind'='receipt' THEN 'participant_receipt' ELSE 'participant_refund' END,p.event
        FROM jsonb_array_elements(d.terms->'movements') p(event)
        UNION ALL
        SELECT (p.event->>'date')::date,'reimbursement:'||(p.n-1),'recorded','owner_reimbursement',p.event
        FROM jsonb_array_elements(d.terms#>'{owner,reimbursements}') WITH ORDINALITY p(event,n)
        UNION ALL
        SELECT (p.event->>'date')::date,'private_interest:'||(p.event->>'id'),'recorded','private_interest',p.event
        FROM jsonb_array_elements(NULLIF(d.terms#>'{private_terms,interest_payments}','null'::jsonb)) p(event)
        UNION ALL
        SELECT (p.event->>'effective_on')::date,'rate:'||(p.n-1),
            CASE WHEN (p.event->>'effective_on')::date>(d.loan->>'as_of')::date THEN 'planned' ELSE 'contract' END,
            'rate_change',p.event
        FROM jsonb_array_elements(d.loan->'rate_changes') WITH ORDINALITY p(event,n)
        UNION ALL
        SELECT (p.event->>'date')::date,'refinance:'||(p.n-1),'recorded','refinance',p.event
        FROM jsonb_array_elements(d.loan->'refinancings') WITH ORDINALITY p(event,n)
        UNION ALL
        SELECT (p.event->>'due_on')::date,'contribution:'||c.plan_revision||':'||(p.n-1),
            'planned','contribution',p.event||jsonb_build_object('plan_revision',c.plan_revision)
        FROM LATERAL (SELECT plan_revision,plan FROM distributed_contribution_plans c
            WHERE c.profile_id=$1 AND c.loan_id=d.loan_id ORDER BY c.plan_revision DESC LIMIT 1) c
        CROSS JOIN LATERAL jsonb_array_elements(c.plan->'entries') WITH ORDINALITY p(event,n)
    ) x
    WHERE d.valid_from<=x.date AND (d.valid_until IS NULL OR x.date<d.valid_until)
), events AS (
    SELECT * FROM structure_events UNION ALL SELECT * FROM ledger_events
    UNION ALL SELECT * FROM plan_events UNION ALL SELECT * FROM valuation_events
    UNION ALL SELECT * FROM portfolio_events UNION ALL SELECT * FROM object_model_events
    UNION ALL SELECT * FROM distributed_events
)
SELECT to_jsonb(e) || CASE WHEN names.name IS NULL THEN '{}'::jsonb
    ELSE jsonb_build_object('data',e.data||jsonb_build_object('instrument_name',names.name)) END
FROM (
    SELECT * FROM events
    WHERE date BETWEEN $4 AND $5 AND ($6::text IS NULL OR category=$6)
      AND ($7::date IS NULL OR (date,key COLLATE "C")>($7,$8::text COLLATE "C"))
    ORDER BY date,key COLLATE "C" LIMIT 101
) e
CROSS JOIN LATERAL (
    SELECT coalesce(e.data#>>'{trade,instrument}',e.data#>>'{mark,instrument}') AS instrument
) paper
LEFT JOIN LATERAL (
    SELECT definition->>'name' AS name FROM private_bond_definitions
    WHERE profile_id=$1 AND id=CASE WHEN paper.instrument ~ '^bond:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        THEN substring(paper.instrument from 6)::uuid END
    ORDER BY revision DESC LIMIT 1
) names ON true
ORDER BY e.date,e.key COLLATE "C"
