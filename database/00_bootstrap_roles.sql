-- Run this complete file as postgres, connected to the postgres database.
-- Creates missing roles only. Existing passwords and role attributes are untouched.
-- No password is embedded. New penguin_app roles need a password set separately.
BEGIN;

DO $roles$
DECLARE
    v_role record;
    v_existing record;
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres' THEN
        RAISE EXCEPTION 'Open the postgres database as postgres for role setup.';
    END IF;

    FOR v_role IN
        SELECT * FROM (VALUES
            ('penguin_app', true),
            ('penguin_claim_reviewer', false),
            ('penguin_return_confirmer', false)
        ) AS roles(role_name, can_login)
    LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role.role_name) THEN
            EXECUTE format(
                'CREATE ROLE %I %s NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
                v_role.role_name,
                CASE WHEN v_role.can_login THEN 'LOGIN' ELSE 'NOLOGIN' END
            );
            RAISE NOTICE 'Created role: %', v_role.role_name;
        END IF;

        SELECT * INTO STRICT v_existing
        FROM pg_roles WHERE rolname = v_role.role_name;

        IF v_existing.rolcanlogin IS DISTINCT FROM v_role.can_login
           OR v_existing.rolsuper OR v_existing.rolcreatedb
           OR v_existing.rolcreaterole OR v_existing.rolreplication
           OR v_existing.rolbypassrls THEN
            RAISE EXCEPTION 'Role % has unexpected attributes; no automatic changes were made.',
                v_role.role_name;
        END IF;

        -- These dedicated roles must not inherit or assume other database roles.
        IF EXISTS (SELECT 1 FROM pg_auth_members WHERE member = v_existing.oid) THEN
            RAISE EXCEPTION 'Role % has unexpected role memberships; review before proceeding.',
                v_role.role_name;
        END IF;
    END LOOP;

    RAISE NOTICE 'PASS: database roles exist with the expected restrictions.';
END;
$roles$;

COMMIT;
