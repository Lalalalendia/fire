CREATE TABLE financial_people (
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    id uuid NOT NULL,
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    archived boolean NOT NULL DEFAULT false,
    PRIMARY KEY (profile_id, id),
    UNIQUE (profile_id, label),
    CHECK (id <> profile_id OR NOT archived)
);

INSERT INTO financial_people (profile_id, id, label)
SELECT id, id, 'Я' FROM profiles;

CREATE FUNCTION create_financial_self() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO financial_people (profile_id, id, label) VALUES (NEW.id, NEW.id, 'Я');
    RETURN NEW;
END;
$$;

CREATE TRIGGER profile_financial_self AFTER INSERT ON profiles
    FOR EACH ROW EXECUTE FUNCTION create_financial_self();

CREATE TABLE financial_objects (
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN (
        'cash', 'loan', 'mortgage', 'deposit', 'savings', 'credit_card',
        'installment', 'portfolio', 'margin', 'property', 'income', 'expense', 'other'
    )),
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    settings jsonb CHECK (settings IS NULL OR jsonb_typeof(settings) = 'object'),
    archived boolean NOT NULL DEFAULT false,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, id)
);

CREATE TABLE financial_ownership_sets (
    profile_id uuid NOT NULL,
    object_id uuid NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    effective_on date NOT NULL,
    contract_person_id uuid NOT NULL,
    flow_person_id uuid NOT NULL,
    PRIMARY KEY (profile_id, object_id, revision),
    FOREIGN KEY (profile_id, object_id) REFERENCES financial_objects(profile_id, id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, contract_person_id) REFERENCES financial_people(profile_id, id),
    FOREIGN KEY (profile_id, flow_person_id) REFERENCES financial_people(profile_id, id)
);
CREATE INDEX financial_ownership_dates
    ON financial_ownership_sets (profile_id, object_id, effective_on DESC, revision DESC);

CREATE TABLE financial_object_shares (
    profile_id uuid NOT NULL,
    object_id uuid NOT NULL,
    ownership_revision bigint NOT NULL,
    person_id uuid NOT NULL,
    share_bps integer NOT NULL CHECK (share_bps BETWEEN 1 AND 10000),
    PRIMARY KEY (profile_id, object_id, ownership_revision, person_id),
    FOREIGN KEY (profile_id, object_id, ownership_revision)
        REFERENCES financial_ownership_sets(profile_id, object_id, revision) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, person_id) REFERENCES financial_people(profile_id, id)
);

CREATE FUNCTION verify_financial_ownership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (SELECT coalesce(sum(share_bps), 0) FROM financial_object_shares
        WHERE profile_id = NEW.profile_id AND object_id = NEW.object_id
          AND ownership_revision = NEW.revision) <> 10000 THEN
        RAISE EXCEPTION 'Ownership shares must total 100 percent' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER financial_ownership_total
    AFTER INSERT ON financial_ownership_sets DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION verify_financial_ownership();
