CREATE TABLE profiles (
    id uuid PRIMARY KEY,
    login text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    recovery_hash bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (length(login) BETWEEN 3 AND 40),
    CHECK (octet_length(recovery_hash) = 32)
);

CREATE TABLE sessions (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_profile ON sessions (profile_id);

CREATE TABLE ledger_accounts (
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    id uuid NOT NULL,
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    currency text NOT NULL CHECK (currency IN ('RUB', 'BYN', 'KZT', 'USD', 'EUR')),
    kind text NOT NULL CHECK (kind IN ('cash', 'asset', 'debt', 'income', 'expense', 'equity')),
    PRIMARY KEY (profile_id, id),
    UNIQUE (profile_id, id, currency)
);

CREATE TABLE ledger_operations (
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    id uuid NOT NULL,
    happened_on date NOT NULL,
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    request jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, id)
);
CREATE INDEX ledger_operations_date ON ledger_operations (profile_id, happened_on, id);

CREATE TABLE ledger_entries (
    profile_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    account_id uuid NOT NULL,
    currency text NOT NULL,
    amount numeric(15, 2) NOT NULL CHECK (amount <> 0),
    PRIMARY KEY (profile_id, operation_id, account_id),
    FOREIGN KEY (profile_id, operation_id) REFERENCES ledger_operations(profile_id, id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, account_id, currency) REFERENCES ledger_accounts(profile_id, id, currency)
);

CREATE FUNCTION verify_ledger_operation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (SELECT count(*) FROM ledger_entries WHERE profile_id = NEW.profile_id AND operation_id = NEW.id) < 2
        OR EXISTS (
            SELECT currency FROM ledger_entries
            WHERE profile_id = NEW.profile_id AND operation_id = NEW.id
            GROUP BY currency HAVING sum(amount) <> 0
        )
    THEN
        RAISE EXCEPTION 'Unbalanced ledger operation' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER ledger_operation_is_balanced
    AFTER INSERT ON ledger_operations DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION verify_ledger_operation();

CREATE TABLE saved_comparisons (
    id uuid NOT NULL,
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    input jsonb NOT NULL,
    result jsonb NOT NULL,
    calculation_version text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, id)
);
