CREATE TABLE sites (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    organization_id UUID NOT NULL,

    site_code TEXT,

    name TEXT NOT NULL,

    description TEXT,

    address_line_1 TEXT NOT NULL,

    address_line_2 TEXT,

    locality TEXT,

    city TEXT NOT NULL,

    state_region TEXT,

    postal_code TEXT,

    country_code CHAR(2) NOT NULL,

    timezone TEXT NOT NULL,

    status TEXT NOT NULL DEFAULT 'ACTIVE'
        CHECK (
            status IN (
                'ACTIVE',
                'INACTIVE',
                'MAINTENANCE',
                'ARCHIVED'
            )
        ),

    created_by_user_id UUID NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT fk_site_organization
        FOREIGN KEY (organization_id)
        REFERENCES organizations(id),

    -- Creator must be a member of this organization
    CONSTRAINT fk_site_creator_membership
        FOREIGN KEY (created_by_user_id, organization_id)
        REFERENCES organization_memberships(user_id, organization_id),

    CONSTRAINT unique_site_id_organization
        UNIQUE (id, organization_id),

    CHECK (country_code ~ '^[A-Z]{2}$')
);

CREATE INDEX sites_organization_status_idx
ON sites(organization_id, status);

CREATE UNIQUE INDEX sites_code_uidx
ON sites(organization_id, site_code)
WHERE site_code IS NOT NULL;