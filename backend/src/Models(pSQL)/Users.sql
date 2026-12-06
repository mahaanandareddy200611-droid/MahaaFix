CREATE TABLE users (

    -- Identity
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    name TEXT NOT NULL
        CHECK (BTRIM(name) <> ''),

    email TEXT NOT NULL
        CHECK (BTRIM(email) <> ''),

    phone_number TEXT,

    -- Authentication
    password_hash TEXT NOT NULL,

    -- Account state
    account_status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION'
        CHECK (
            account_status IN (
                'PENDING_VERIFICATION',
                'ACTIVE',
                'SUSPENDED',
                'DEACTIVATED'
            )
        ),

    -- Verification
    email_verified_at TIMESTAMPTZ,

    phone_verified_at TIMESTAMPTZ,

    -- Security
    password_changed_at TIMESTAMPTZ,

    last_login_at TIMESTAMPTZ,

    -- Timestamps
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX users_email_normalized_uidx
ON users (LOWER(BTRIM(email)));