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

-- A dedicated brokerage cash account contains actual available money, not a
-- negative loan balance. Margin debt remains a separate confirmed liability.
CREATE TABLE portfolio_cash_accounts (
    profile_id uuid NOT NULL,
    portfolio_id uuid NOT NULL,
    broker_account text NOT NULL CHECK (length(broker_account) BETWEEN 1 AND 80),
    currency text NOT NULL,
    cash_account_id uuid NOT NULL,
    PRIMARY KEY (profile_id, portfolio_id, broker_account, currency),
    UNIQUE (profile_id, cash_account_id),
    FOREIGN KEY (profile_id, portfolio_id) REFERENCES private_portfolios(profile_id,id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, cash_account_id, currency) REFERENCES ledger_accounts(profile_id,id,currency)
);

CREATE FUNCTION verify_portfolio_cash(p_profile uuid, p_account uuid) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
    -- Lock even an unbound cash account: a concurrent binding must not miss
    -- a new entry. NO KEY UPDATE is compatible with the entry's FK lock.
    PERFORM id FROM ledger_accounts
    WHERE profile_id=p_profile AND id=p_account AND kind='cash' FOR NO KEY UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
    IF NOT EXISTS(SELECT 1 FROM portfolio_cash_accounts
        WHERE profile_id=p_profile AND cash_account_id=p_account) THEN RETURN; END IF;
    IF EXISTS(
        SELECT 1 FROM (
            SELECT sum(sum(e.amount)) OVER (ORDER BY o.happened_on) AS balance
            FROM ledger_entries e JOIN ledger_operations o
              ON o.profile_id=e.profile_id AND o.id=e.operation_id
            WHERE e.profile_id=p_profile AND e.account_id=p_account
            GROUP BY o.happened_on
        ) days WHERE days.balance < 0
    ) THEN
        RAISE EXCEPTION 'Negative brokerage cash balance' USING
            ERRCODE='23514', CONSTRAINT='portfolio_cash_nonnegative';
    END IF;
END;
$$;

CREATE FUNCTION verify_portfolio_cash_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='DELETE' THEN
        PERFORM verify_portfolio_cash(OLD.profile_id, OLD.account_id);
    ELSE
        PERFORM verify_portfolio_cash(NEW.profile_id, NEW.account_id);
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER portfolio_cash_entry_check
AFTER INSERT OR DELETE ON ledger_entries DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION verify_portfolio_cash_entry();

CREATE FUNCTION verify_portfolio_cash_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM verify_portfolio_cash(NEW.profile_id, NEW.cash_account_id);
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER portfolio_cash_binding_check
AFTER INSERT ON portfolio_cash_accounts DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION verify_portfolio_cash_binding();
