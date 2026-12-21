import 'dotenv/config';

/**
 * Unit tests never touch the database, but importing modules validates the environment.
 * Provide inert placeholders only for values that are not set. Integration tests detect the
 * placeholder and skip themselves instead of pretending to pass.
 */
export const PLACEHOLDER_DB = 'libsql://unit-tests-no-database.invalid';
process.env.DATABASE_URL ||= PLACEHOLDER_DB;
process.env.DATABASE_AUTH_TOKEN ||= 'placeholder';
process.env.JWT_SECRET ||= 'unit-test-secret-unit-test-secret-0123456789';
process.env.SIMULATOR_ENABLED = 'false';
process.env.LOG_LEVEL ??= 'warn';
process.env.NODE_ENV = 'test';
// Bootstrap credentials are only used by scripts/bootstrap-admin.ts, never by tests.
delete process.env.ADMIN_BOOTSTRAP_PASSWORD;
delete process.env.ADMIN_BOOTSTRAP_EMAIL;
