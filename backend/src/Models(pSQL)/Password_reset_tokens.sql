CREATE TABLE password_reset_tokens (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL,

    purpose TEXT NOT NULL DEFAULT 'PASSWORD_RESET'
        CHECK (
            purpose IN ('PASSWORD_RESET')
        ),

    -- Store an HMAC/hash, never the plaintext OTP
    token_hash TEXT NOT NULL UNIQUE,

    delivery_channel TEXT NOT NULL
        CHECK (
            delivery_channel IN ('EMAIL', 'SMS')
        ),

    destination_masked TEXT,

    request_ip INET,

    attempt_count INTEGER NOT NULL DEFAULT 0,

    max_attempts INTEGER NOT NULL DEFAULT 5,

    expires_at TIMESTAMPTZ NOT NULL,

    consumed_at TIMESTAMPTZ,

    invalidated_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT fk_reset_user
        FOREIGN KEY (user_id)
        REFERENCES users(id),

    CHECK (attempt_count >= 0),

    CHECK (max_attempts > 0),

    CHECK (attempt_count <= max_attempts),

    CHECK (expires_at > created_at),

    CHECK (
        consumed_at IS NULL
        OR invalidated_at IS NULL
    )
);

CREATE INDEX password_reset_user_time_idx
ON password_reset_tokens(user_id, created_at DESC);

CREATE INDEX password_reset_expiration_idx
ON password_reset_tokens(expires_at);