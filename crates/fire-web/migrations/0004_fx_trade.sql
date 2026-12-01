ALTER TABLE ledger_accounts ADD COLUMN system_key text;
CREATE UNIQUE INDEX ledger_system_accounts ON ledger_accounts(profile_id, currency, system_key)
    WHERE system_key IS NOT NULL;

CREATE TABLE exchange_operations (
    profile_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    paid_amount numeric(15,2) NOT NULL CHECK (paid_amount > 0),
    received_amount numeric(15,2) NOT NULL CHECK (received_amount > 0),
    fee numeric(15,2) NOT NULL CHECK (fee >= 0),
    paid_currency text NOT NULL,
    received_currency text NOT NULL,
    PRIMARY KEY (profile_id, operation_id),
    FOREIGN KEY (profile_id, operation_id) REFERENCES ledger_operations(profile_id, id) ON DELETE CASCADE,
    CHECK (paid_currency <> received_currency)
);
