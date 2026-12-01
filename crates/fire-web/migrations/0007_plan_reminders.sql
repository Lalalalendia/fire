CREATE TABLE read_plan_reminders (
    profile_id uuid NOT NULL,
    plan_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('upcoming', 'overdue')),
    read_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, plan_id, kind),
    FOREIGN KEY (profile_id, plan_id) REFERENCES planned_movements(profile_id, id) ON DELETE CASCADE
);
