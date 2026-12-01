CREATE TABLE portfolio_trade_postings (
    profile_id uuid NOT NULL,
    portfolio_id uuid NOT NULL,
    trade_index integer NOT NULL CHECK (trade_index >= 0),
    link_id uuid NOT NULL UNIQUE,
    operation_id uuid NOT NULL,
    reversal_operation_id uuid,
    trade jsonb NOT NULL,
    accounting jsonb NOT NULL,
    PRIMARY KEY (profile_id, operation_id),
    UNIQUE (profile_id, reversal_operation_id),
    FOREIGN KEY (profile_id, portfolio_id) REFERENCES private_portfolios(profile_id, id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, operation_id) REFERENCES ledger_operations(profile_id, id),
    FOREIGN KEY (profile_id, reversal_operation_id) REFERENCES ledger_operations(profile_id, id),
    CHECK (operation_id IS DISTINCT FROM reversal_operation_id)
);

CREATE UNIQUE INDEX portfolio_trade_postings_active
    ON portfolio_trade_postings (profile_id, portfolio_id, trade_index)
    WHERE reversal_operation_id IS NULL;
