ALTER TABLE financial_object_actuals
    ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);

CREATE TABLE financial_movement_corrections (
    profile_id uuid NOT NULL,
    object_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    previous jsonb NOT NULL,
    corrected_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, operation_id, revision),
    FOREIGN KEY (profile_id, object_id) REFERENCES financial_objects(profile_id, id) ON DELETE CASCADE
);
