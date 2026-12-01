CREATE TABLE financial_object_valuations (
    profile_id uuid NOT NULL,
    object_id uuid NOT NULL,
    valued_on date NOT NULL,
    amount numeric(15,2) NOT NULL CHECK (amount BETWEEN 0 AND 1000000000000),
    currency text NOT NULL CHECK (currency IN ('RUB','BYN','KZT','USD','EUR')),
    PRIMARY KEY (profile_id,object_id,valued_on),
    FOREIGN KEY (profile_id,object_id) REFERENCES financial_objects(profile_id,id) ON DELETE CASCADE
);
