CREATE TABLE financial_margin_links (
    profile_id uuid NOT NULL,
    margin_id uuid NOT NULL,
    portfolio_object_id uuid NOT NULL,
    broker_account text NOT NULL CHECK (length(broker_account) BETWEEN 1 AND 120),
    currency text NOT NULL CHECK (currency IN ('RUB','BYN','KZT','USD','EUR')),
    PRIMARY KEY (profile_id,margin_id),
    UNIQUE (profile_id,portfolio_object_id,broker_account,currency),
    FOREIGN KEY (profile_id,margin_id) REFERENCES financial_objects(profile_id,id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id,portfolio_object_id) REFERENCES financial_portfolio_objects(profile_id,object_id),
    CHECK (margin_id <> portfolio_object_id)
);
