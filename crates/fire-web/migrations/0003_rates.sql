CREATE TABLE exchange_rate_overrides (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    base_code text NOT NULL CHECK (base_code IN ('RUB','BYN','KZT','USD','EUR')),
    quote_code text NOT NULL CHECK (quote_code IN ('RUB','BYN','KZT','USD','EUR')),
    starts_on date NOT NULL,
    ends_on date NOT NULL,
    rate numeric(24,12) NOT NULL CHECK (rate > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    reset_at timestamptz,
    CHECK (base_code <> quote_code AND starts_on <= ends_on)
);
CREATE INDEX exchange_rate_overrides_lookup
    ON exchange_rate_overrides(profile_id, base_code, quote_code, starts_on, ends_on)
    WHERE reset_at IS NULL;

CREATE TABLE cbr_exchange_rates (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    effective_on date NOT NULL,
    currency text NOT NULL CHECK (currency IN ('BYN','KZT','USD','EUR')),
    nominal integer NOT NULL CHECK (nominal > 0),
    value_rub numeric(24,12) NOT NULL CHECK (value_rub > 0),
    loaded_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (effective_on, currency, nominal, value_rub)
);
CREATE INDEX cbr_exchange_rates_lookup ON cbr_exchange_rates(effective_on, currency, id);
