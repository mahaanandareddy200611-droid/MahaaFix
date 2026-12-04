CREATE TABLE user_addresses (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL,

    label TEXT NOT NULL,

    address_line_1 TEXT NOT NULL,

    address_line_2 TEXT,

    locality TEXT,

    city TEXT NOT NULL,

    state_region TEXT,

    postal_code TEXT,

    country_code CHAR(2) NOT NULL,

    is_primary BOOLEAN NOT NULL DEFAULT FALSE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    FOREIGN KEY (user_id)
        REFERENCES users(id)
        ON DELETE CASCADE,

    CHECK (country_code ~ '^[A-Z]{2}$')
);

CREATE UNIQUE INDEX user_one_primary_address_uq
ON user_addresses(user_id)
WHERE is_primary = TRUE;