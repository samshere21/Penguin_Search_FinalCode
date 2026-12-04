-- Run alone as postgres from the postgres database, with Auto-commit ON.
-- Do not wrap CREATE DATABASE in BEGIN/COMMIT.
-- If the database already exists, stop. Do not drop any database to rerun this.
CREATE DATABASE penguin_search_setup_check
    WITH OWNER = postgres TEMPLATE = template0;
