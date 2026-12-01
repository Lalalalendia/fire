CREATE TABLE financial_portfolio_objects (
    profile_id uuid NOT NULL,
    object_id uuid NOT NULL,
    portfolio_id uuid NOT NULL,
    PRIMARY KEY (profile_id,object_id),
    UNIQUE (profile_id,portfolio_id),
    FOREIGN KEY (profile_id,object_id) REFERENCES financial_objects(profile_id,id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id,portfolio_id) REFERENCES private_portfolios(profile_id,id)
);
