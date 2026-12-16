-- Product metadata and an explicit, same-profile link to the independent real-estate asset.
-- Existing mortgages have an unknown purpose until the owner chooses it.
ALTER TABLE financial_objects
    ADD COLUMN mortgage_purpose text,
    ADD COLUMN property_object_id uuid,
    ADD COLUMN property_details jsonb,
    ADD CONSTRAINT mortgage_purpose_check CHECK (
        mortgage_purpose IS NULL OR
        (kind='mortgage' AND mortgage_purpose IN ('purchase','collateral'))
    ),
    ADD CONSTRAINT mortgage_property_check CHECK (
        property_object_id IS NULL OR
        (kind='mortgage' AND mortgage_purpose IS NOT NULL AND property_object_id<>id)
    ),
    ADD CONSTRAINT mortgage_property_fk FOREIGN KEY (profile_id,property_object_id)
        REFERENCES financial_objects(profile_id,id),
    ADD CONSTRAINT property_details_check CHECK (
        property_details IS NULL OR
        (kind='property' AND jsonb_typeof(property_details)='object')
    );
CREATE INDEX financial_objects_property_link
    ON financial_objects(profile_id,property_object_id) WHERE property_object_id IS NOT NULL;
