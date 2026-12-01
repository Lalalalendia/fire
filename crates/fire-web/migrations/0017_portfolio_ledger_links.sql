CREATE TABLE portfolio_ledger_links (
    profile_id uuid NOT NULL,
    portfolio_id uuid NOT NULL,
    trade_index integer NOT NULL CHECK (trade_index >= 0),
    trade jsonb NOT NULL,
    link_id uuid NOT NULL UNIQUE,
    operation_id uuid NOT NULL,
    cash_account_id uuid NOT NULL,
    linked_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, portfolio_id, trade_index),
    UNIQUE (profile_id, operation_id, cash_account_id),
    FOREIGN KEY (profile_id, portfolio_id) REFERENCES private_portfolios(profile_id, id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, operation_id, cash_account_id)
        REFERENCES ledger_entries(profile_id, operation_id, account_id)
);

CREATE INDEX portfolio_ledger_operation ON portfolio_ledger_links (profile_id, operation_id);
