-- Keep the status visible at the end of each UTC reporting day. Existing
-- archived cards have no reliable archive date; keep their legacy exclusion
-- until the owner next changes their status. No valuation rows are changed.
CREATE TABLE financial_object_archive_days (
    profile_id uuid NOT NULL,
    object_id uuid NOT NULL,
    effective_on date NOT NULL,
    archived boolean NOT NULL,
    PRIMARY KEY (profile_id, object_id, effective_on),
    FOREIGN KEY (profile_id, object_id)
        REFERENCES financial_objects(profile_id,id) ON DELETE CASCADE
);

INSERT INTO financial_object_archive_days(profile_id,object_id,effective_on,archived)
SELECT profile_id,id,'-infinity'::date,true FROM financial_objects WHERE archived;

CREATE FUNCTION remember_financial_object_archive_day() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO financial_object_archive_days(profile_id,object_id,effective_on,archived)
    VALUES (NEW.profile_id,NEW.id,(statement_timestamp() AT TIME ZONE 'UTC')::date,NEW.archived)
    ON CONFLICT (profile_id,object_id,effective_on) DO UPDATE SET archived=EXCLUDED.archived;
    RETURN NEW;
END;
$$;

CREATE TRIGGER financial_object_archive_day
AFTER UPDATE OF archived ON financial_objects
FOR EACH ROW WHEN (OLD.archived IS DISTINCT FROM NEW.archived)
EXECUTE FUNCTION remember_financial_object_archive_day();
