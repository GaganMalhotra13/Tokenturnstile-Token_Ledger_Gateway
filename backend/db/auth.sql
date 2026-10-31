-- =====================================================================
-- Real authentication: users table, linked to a department
-- =====================================================================
-- pgcrypto's crypt()/gen_salt('bf') produces standard bcrypt hashes,
-- fully compatible with bcryptjs.compare() on the Node side -- no need
-- to run JS at seed time just to hash a password.
--
-- department_id links a signed-up member to the department whose
-- budget/traffic they see on their personalized "My Console" page.
-- It's nullable because the seeded System Admin account oversees every
-- department rather than belonging to one.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

DROP TABLE IF EXISTS users CASCADE;

CREATE TABLE users (
    user_id       SERIAL PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    name          TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'member', -- 'member' | 'System Admin'
    department_id INT REFERENCES departments(department_id),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Demo account for testing:
-- The seed script supplies app.demo_admin_password from its environment.
DO $$
DECLARE
    demo_password TEXT := current_setting('app.demo_admin_password', true);
BEGIN
    IF demo_password IS NULL OR demo_password = '' THEN
        RAISE EXCEPTION 'Set app.demo_admin_password before creating the demo admin';
    END IF;

    INSERT INTO users (email, password_hash, name, role, department_id)
    VALUES (
        'demo@tokenturnstile.dev',
        crypt(demo_password, gen_salt('bf')),
        'Gagan Malhotra',
        'System Admin',
        NULL
    );
END
$$;
