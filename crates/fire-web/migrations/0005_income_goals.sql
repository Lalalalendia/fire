CREATE TABLE income_goals (
    id uuid NOT NULL,
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
    currency text NOT NULL CHECK (currency IN ('RUB','BYN','KZT','USD','EUR')),
    starts_on date NOT NULL,
    ends_on date NOT NULL,
    target numeric(15,2) NOT NULL CHECK (target > 0),
    PRIMARY KEY (profile_id, id),
    CHECK (starts_on <= ends_on)
);
