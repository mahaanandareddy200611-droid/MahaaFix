CREATE TABLE site_locations (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    site_id UUID NOT NULL,

    parent_location_id UUID,

    code TEXT,

    name TEXT NOT NULL,

    location_type TEXT NOT NULL
        CHECK (
            location_type IN (
                'BUILDING',
                'FLOOR',
                'ROOM',
                'AREA',
                'OTHER'
            )
        ),

    description TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT fk_location_site
        FOREIGN KEY (site_id)
        REFERENCES sites(id),

    -- Required for same-site composite relationships
    CONSTRAINT unique_site_location
        UNIQUE (site_id, id),

    -- Parent must belong to the same site
    CONSTRAINT fk_parent_location
        FOREIGN KEY (site_id, parent_location_id)
        REFERENCES site_locations(site_id, id),

    CHECK (
        parent_location_id IS NULL
        OR parent_location_id <> id
    )
);

CREATE INDEX site_locations_parent_idx
ON site_locations(site_id, parent_location_id);

CREATE UNIQUE INDEX site_locations_code_uidx
ON site_locations(site_id, code)
WHERE code IS NOT NULL;