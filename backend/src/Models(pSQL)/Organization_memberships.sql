CREATE TABLE organization_memberships (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL,

    organization_id UUID NOT NULL,

    -- Organization-specific role
    role TEXT NOT NULL
        CHECK (
            role IN (
                'OWNER',
                'ADMIN',
                'MANAGER',
                'TECHNICIAN',
                'MEMBER',
                'VIEWER'
            )
        ),

    status TEXT NOT NULL DEFAULT 'INVITED'
        CHECK (
            status IN (
                'INVITED',
                'ACTIVE',
                'SUSPENDED',
                'LEFT'
            )
        ),

    -- Organization-specific identity
    display_name TEXT,

    work_email TEXT,

    work_phone TEXT,

    -- Invitation information
    invited_by_user_id UUID,

    invited_at TIMESTAMPTZ,

    joined_at TIMESTAMPTZ,

    left_at TIMESTAMPTZ,

    -- Location tracking permission
    location_tracking_enabled BOOLEAN NOT NULL DEFAULT FALSE,

    location_tracking_consent_at TIMESTAMPTZ,

    location_tracking_disabled_at TIMESTAMPTZ,

    -- Timestamps
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    -- User relationship
    CONSTRAINT fk_membership_user
        FOREIGN KEY (user_id)
        REFERENCES users(id),

    -- Organization relationship
    CONSTRAINT fk_membership_organization
        FOREIGN KEY (organization_id)
        REFERENCES organizations(id),

    -- Inviter must belong to the same organization
    CONSTRAINT fk_membership_inviter
        FOREIGN KEY (invited_by_user_id, organization_id)
        REFERENCES organization_memberships(user_id, organization_id),

    -- One membership per user per organization
    CONSTRAINT unique_user_organization
        UNIQUE (user_id, organization_id),

    -- Required for certain composite references later
    CONSTRAINT unique_membership_id_user
        UNIQUE (id, user_id),

    CHECK (
        status <> 'ACTIVE'
        OR joined_at IS NOT NULL
    ),

    CHECK (
        NOT location_tracking_enabled
        OR (
            role = 'TECHNICIAN'
            AND location_tracking_consent_at IS NOT NULL
            AND status = 'ACTIVE'
        )
    ),

    CHECK (
        invited_by_user_id IS NULL
        OR invited_by_user_id <> user_id
    )
);

CREATE INDEX memberships_organization_role_status_idx
ON organization_memberships(
    organization_id,
    role,
    status
);

CREATE INDEX memberships_inviter_idx
ON organization_memberships(
    invited_by_user_id,
    organization_id
)
WHERE invited_by_user_id IS NOT NULL;

CREATE UNIQUE INDEX memberships_work_email_uidx
ON organization_memberships(
    organization_id,
    LOWER(BTRIM(work_email))
)
WHERE work_email IS NOT NULL;