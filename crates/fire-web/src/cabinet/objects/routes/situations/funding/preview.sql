SELECT o.id,o.label,o.kind,o.revision,o.settings,o.archived,
    m.role,sm.valid_from,sm.valid_until,
    CASE WHEN v.amount IS NOT NULL THEN
        jsonb_build_object('amount',v.amount::text,'currency',v.currency)
    END AS valuation,
    coalesce(own.contract_person_id=$1 AND EXISTS(
        SELECT 1 FROM financial_object_shares sh
        WHERE sh.profile_id=$1 AND sh.object_id=o.id
          AND sh.ownership_revision=own.revision AND sh.person_id=$1 AND sh.share_bps=10000
    ),false) AS owned,
    EXISTS(SELECT 1 FROM distributed_loan_contracts d
        WHERE d.profile_id=$1 AND d.bank_object_id=o.id) AS distributed
FROM financial_funding_group_members m
JOIN financial_objects o ON o.profile_id=m.profile_id AND o.id=m.object_id
JOIN financial_situation_members sm ON sm.profile_id=m.profile_id
    AND sm.situation_id=m.situation_id AND sm.revision=m.situation_revision
    AND sm.kind='object' AND sm.object_id=m.object_id
LEFT JOIN eligible_financial_object_valuations v ON v.profile_id=$1 AND v.object_id=o.id AND v.valued_on=$5
LEFT JOIN LATERAL (
    SELECT revision,contract_person_id FROM financial_ownership_sets
    WHERE profile_id=$1 AND object_id=o.id AND effective_on<=$5
    ORDER BY effective_on DESC,revision DESC LIMIT 1
) own ON true
WHERE m.profile_id=$1 AND m.situation_id=$2 AND m.group_id=$3 AND m.group_revision=$4
ORDER BY o.id
