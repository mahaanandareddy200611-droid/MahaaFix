CREATE TABLE organizations (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    name TEXT NOT NULL
        CHECK (BTRIM(name) <> ''),

    type TEXT NOT NULL
        CHECK (
            type IN (
                'HOUSEHOLD',
                'BUSINESS',
                'SERVICE_PROVIDER',
                'ENTERPRISE',
                'COLONY',
                'ORGANIZATION'
            )
        ),

    description TEXT,

    status TEXT NOT NULL DEFAULT 'ACTIVE'
        CHECK (
            status IN (
                'ACTIVE',
                'SUSPENDED',
                'ARCHIVED'
            )
        ),

    created_by_user_id UUID NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT fk_organization_creator -- name as foreign key origanization creator
        FOREIGN KEY (created_by_user_id) -- at there created by was 
        REFERENCES users(id)            -- by this users id 
        ON DELETE RESTRICT              -- if deleting we are restricting 
);