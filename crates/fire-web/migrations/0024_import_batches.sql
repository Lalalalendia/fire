-- Import provenance: only operations inserted by this particular committed batch.
-- Previously imported operations are never retroactively attributed to a batch.
CREATE TABLE import_batches (
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    id uuid NOT NULL,
    source text NOT NULL CHECK (length(source) BETWEEN 1 AND 120),
    currency text NOT NULL CHECK (currency IN ('RUB','BYN','KZT','USD','EUR')),
    preview_token text NOT NULL CHECK (preview_token ~ '^[0-9a-f]{64}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, id),
    UNIQUE (profile_id, preview_token)
);

CREATE TABLE import_batch_operations (
    profile_id uuid NOT NULL,
    batch_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    position smallint NOT NULL CHECK (position BETWEEN 1 AND 300),
    PRIMARY KEY (profile_id, batch_id, position),
    UNIQUE (profile_id, operation_id),
    FOREIGN KEY (profile_id, batch_id) REFERENCES import_batches(profile_id, id) ON DELETE CASCADE,
    FOREIGN KEY (profile_id, operation_id) REFERENCES ledger_operations(profile_id, id)
);
CREATE INDEX import_batches_recent ON import_batches (profile_id, created_at DESC, id);
