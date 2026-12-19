WITH members AS (
    SELECT object_id FROM financial_situation_members
    WHERE profile_id=$1 AND situation_id=$2 AND revision=$3
      AND object_id IS NOT NULL AND valid_from<=$4
      AND (valid_until IS NULL OR $4<valid_until)
)
SELECT o.id,o.kind,o.label,o.revision,o.archived,o.settings,
    p.input AS portfolio_input,p.revision AS portfolio_revision,
    v.valued_on,v.amount,v.currency,own.contract_person_id,
    (SELECT jsonb_agg(jsonb_build_object('person_id',s.person_id,'share_bps',s.share_bps)
        ORDER BY s.person_id) FROM financial_object_shares s
     WHERE s.profile_id=$1 AND s.object_id=coalesce(ml.portfolio_object_id,o.id)
       AND s.ownership_revision=own.revision) AS shares,
    (SELECT c.loan_id FROM distributed_loan_contracts c WHERE c.profile_id=$1
      AND c.bank_object_id=o.id AND c.starts_on<=$4) AS linked_loan,
    (SELECT count(*) FROM financial_margin_links l
      JOIN financial_objects mo ON mo.profile_id=l.profile_id AND mo.id=l.margin_id
      WHERE l.profile_id=$1 AND l.portfolio_object_id=o.id AND NOT mo.archived
        AND NOT EXISTS(SELECT 1 FROM members m WHERE m.object_id=l.margin_id)) AS omitted_margins
FROM members m JOIN financial_objects o ON o.profile_id=$1 AND o.id=m.object_id
LEFT JOIN financial_margin_links ml ON ml.profile_id=$1 AND ml.margin_id=o.id
LEFT JOIN financial_portfolio_objects pl ON pl.profile_id=$1 AND pl.object_id=o.id
LEFT JOIN private_portfolios p ON p.profile_id=$1 AND p.id=pl.portfolio_id
LEFT JOIN LATERAL (
    SELECT revision,contract_person_id FROM financial_ownership_sets
    WHERE profile_id=$1 AND object_id=coalesce(ml.portfolio_object_id,o.id) AND effective_on<=$4
    ORDER BY effective_on DESC,revision DESC LIMIT 1
) own ON true
LEFT JOIN LATERAL (
    SELECT valued_on,amount,currency FROM eligible_financial_object_valuations
    WHERE profile_id=$1 AND object_id=o.id AND valued_on<=$4
    ORDER BY valued_on DESC LIMIT 1
) v ON true
ORDER BY o.id
