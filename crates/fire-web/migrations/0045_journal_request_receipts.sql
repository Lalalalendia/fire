CREATE TABLE journal_request_receipts (
    profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    route text NOT NULL,
    request_id uuid NOT NULL,
    payload jsonb NOT NULL,
    response jsonb NOT NULL,
    PRIMARY KEY (profile_id, route, request_id)
);

-- Keep historical rows unchanged. A new match gets a generation; an old
-- confirmation can never detach a later re-created match.
ALTER TABLE plan_matches ADD COLUMN link_revision uuid;
ALTER TABLE plan_matches ALTER COLUMN link_revision SET DEFAULT gen_random_uuid();
