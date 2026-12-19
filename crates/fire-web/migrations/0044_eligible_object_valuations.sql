-- Keep imported or historically accepted statements for review/export, but
-- never treat a statement before a recorded loan issuance as its actual debt.
CREATE VIEW eligible_financial_object_valuations AS
SELECT v.*
FROM financial_object_valuations v
JOIN financial_objects o ON o.profile_id=v.profile_id AND o.id=v.object_id
WHERE CASE
    WHEN o.kind IN ('loan','mortgage') AND o.settings->>'loan_origin'='original'
    THEN coalesce(v.valued_on >= (o.settings->>'balance_on')::date,true)
    ELSE true
END;
