-- An incorrect import is corrected by opposite postings on the original dates.
-- Original operations and the relationship to every compensation are retained.
ALTER TABLE import_batches ADD COLUMN reversed_at timestamptz;
ALTER TABLE import_batch_operations ADD COLUMN reversal_operation_id uuid;
ALTER TABLE import_batch_operations
    ADD UNIQUE (profile_id, reversal_operation_id),
    ADD FOREIGN KEY (profile_id, reversal_operation_id)
        REFERENCES ledger_operations(profile_id, id),
    ADD CHECK (operation_id IS DISTINCT FROM reversal_operation_id);

CREATE FUNCTION import_operation_reversed(p_profile uuid, p_operation uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM import_batch_operations
        WHERE profile_id=p_profile AND reversal_operation_id IS NOT NULL
          AND (operation_id=p_operation OR reversal_operation_id=p_operation)
    );
$$;

-- Serialize classification with cancellation on the original ledger row.
-- Protect even clients that try to bypass candidate filtering.
CREATE FUNCTION reject_reversed_import_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    linked_id uuid;
BEGIN
    linked_id := (to_jsonb(NEW)->>TG_ARGV[0])::uuid;
    IF linked_id IS NULL THEN RETURN NEW; END IF;
    PERFORM id FROM ledger_operations
        WHERE profile_id=NEW.profile_id AND id=linked_id FOR UPDATE;
    IF import_operation_reversed(NEW.profile_id, linked_id) THEN
        RAISE EXCEPTION 'Reversed import operation cannot be linked'
            USING ERRCODE='23514', CONSTRAINT='import_reversal_unlinkable';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER import_plan_link_guard BEFORE INSERT OR UPDATE OF operation_id ON plan_matches
FOR EACH ROW EXECUTE FUNCTION reject_reversed_import_link('operation_id');
CREATE TRIGGER import_portfolio_link_guard BEFORE INSERT OR UPDATE OF operation_id ON portfolio_ledger_links
FOR EACH ROW EXECUTE FUNCTION reject_reversed_import_link('operation_id');
CREATE TRIGGER import_interest_link_guard BEFORE INSERT OR UPDATE OF operation_id ON savings_interest_links
FOR EACH ROW EXECUTE FUNCTION reject_reversed_import_link('operation_id');
CREATE TRIGGER import_object_link_guard BEFORE INSERT OR UPDATE OF operation_id ON financial_object_actuals
FOR EACH ROW EXECUTE FUNCTION reject_reversed_import_link('operation_id');
CREATE TRIGGER import_exchange_link_guard BEFORE INSERT OR UPDATE OF operation_id ON exchange_operations
FOR EACH ROW EXECUTE FUNCTION reject_reversed_import_link('operation_id');
CREATE TRIGGER import_trade_link_guard BEFORE INSERT OR UPDATE OF operation_id ON portfolio_trade_postings
FOR EACH ROW EXECUTE FUNCTION reject_reversed_import_link('operation_id');
CREATE TRIGGER import_trade_reversal_guard BEFORE INSERT OR UPDATE OF reversal_operation_id ON portfolio_trade_postings
FOR EACH ROW EXECUTE FUNCTION reject_reversed_import_link('reversal_operation_id');
