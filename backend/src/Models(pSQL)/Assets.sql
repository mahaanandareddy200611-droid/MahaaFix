CREATE TABLE assets (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    site_id UUID NOT NULL,

    location_id UUID,

    parent_asset_id UUID,

    name TEXT NOT NULL,

    asset_tag TEXT,

    category TEXT NOT NULL,

    description TEXT,

    manufacturer TEXT,

    model TEXT,

    serial_number TEXT,

    installation_date DATE,

    warranty_expires_at TIMESTAMPTZ,

    criticality TEXT NOT NULL DEFAULT 'MEDIUM'
        CHECK (
            criticality IN (
                'LOW',
                'MEDIUM',
                'HIGH',
                'CRITICAL'
            )
        ),

    specifications JSONB NOT NULL DEFAULT '{}'::JSONB,

    status TEXT NOT NULL DEFAULT 'ACTIVE'
        CHECK (
            status IN (
                'ACTIVE',
                'UNDER_MAINTENANCE',
                'INACTIVE',
                'RETIRED'
            )
        ),

    created_by_user_id UUID NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT fk_asset_site
        FOREIGN KEY (site_id)
        REFERENCES sites(id),

    -- Each asset ID is unique within its site
    CONSTRAINT unique_site_asset
        UNIQUE (site_id, id),

    -- Asset must be located in the same site
    CONSTRAINT fk_asset_location
        FOREIGN KEY (site_id, location_id)
        REFERENCES site_locations(site_id, id),

    -- Parent must be an asset in the same site
    CONSTRAINT fk_parent_asset
        FOREIGN KEY (site_id, parent_asset_id)
        REFERENCES assets(site_id, id),

    CONSTRAINT fk_asset_creator
        FOREIGN KEY (created_by_user_id)
        REFERENCES users(id),

    CHECK (
        parent_asset_id IS NULL
        OR parent_asset_id <> id
    ),

    CHECK (
        jsonb_typeof(specifications) = 'object'
    ),

    CHECK (
        asset_tag IS NULL
        OR BTRIM(asset_tag) <> ''
    )
);

CREATE INDEX assets_parent_idx
ON assets(site_id, parent_asset_id);

CREATE INDEX assets_location_idx
ON assets(site_id, location_id);

CREATE INDEX assets_site_status_idx
ON assets(site_id, status);