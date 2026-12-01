CREATE TABLE financial_property_bills (
    profile_id uuid NOT NULL,
    object_id uuid NOT NULL,
    id uuid NOT NULL,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    service text NOT NULL CHECK (length(service) BETWEEN 1 AND 120),
    period_on date NOT NULL CHECK (extract(day FROM period_on) = 1),
    due_on date NOT NULL,
    amount numeric(15,2) NOT NULL CHECK (amount BETWEEN 0 AND 1000000000000),
    currency text NOT NULL CHECK (currency IN ('RUB','BYN','KZT','USD','EUR')),
    payer text NOT NULL CHECK (payer IN ('unknown','owner','tenant')),
    paid_on date,
    details jsonb,
    computed_amount numeric(15,2),
    unit text,
    plan_id uuid,
    request jsonb NOT NULL,
    PRIMARY KEY (profile_id,id),
    FOREIGN KEY (profile_id,object_id) REFERENCES financial_objects(profile_id,id),
    FOREIGN KEY (profile_id,plan_id) REFERENCES planned_movements(profile_id,id),
    CHECK (payer <> 'tenant' OR plan_id IS NULL),
    CHECK (paid_on IS NULL OR payer='tenant')
);
CREATE INDEX property_bills_by_object
    ON financial_property_bills(profile_id,object_id,period_on DESC,id);
CREATE UNIQUE INDEX property_bill_plan
    ON financial_property_bills(profile_id,plan_id) WHERE plan_id IS NOT NULL;
