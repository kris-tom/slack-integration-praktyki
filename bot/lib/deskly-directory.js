import { Pool } from 'pg';

// ---------------------------------------------------------------------------
// Deskly user directory: name -> email.
//
// Why: with DUPLICATE names, "name" alone cannot tell people apart. Deskly has
// a unique email in the `users` table (the `email` column, UNIQUE) and Slack
// returns the email in the profile (`profile.email`). Since it is the same
// address, we can use it to resolve an ambiguous name - BUT ONLY when the name
// is ambiguous. Normal matching still works by name.
//
// The Deskly backend does not expose emails through the API (GET /users
// requires an Okta admin token), so we read them directly from the database
// (allowed: no backend changes). The source is enabled only when the POSTGRES_*
// variables are set.
// ---------------------------------------------------------------------------

const DEFAULT_PORT = 5432;

// Maps environment variables to a Postgres connection config.
const connectionFromEnv = (env = process.env) => ({
  host: env.POSTGRES_HOST,
  user: env.POSTGRES_USER || 'postgres',
  password: env.POSTGRES_PASSWORD || 'postgres',
  database: env.POSTGRES_DB || 'mydatabase',
  port: Number(env.POSTGRES_PORT || DEFAULT_PORT),
});

// Should we even try to read emails from the database? Enabled only when a host is set.
export const isDesklyDirectoryConfigured = (env = process.env) => Boolean(env.POSTGRES_HOST);

// Postgres-backed directory. Lazy, shared connection by default.
export const createPostgresDesklyDirectory = ({ pool, connection = connectionFromEnv() } = {}) => {
  const activePool = pool || new Pool({ ...connection, max: 2 });

  return {
    fetchUsers: async () => {
      const result = await activePool.query('SELECT name, email FROM users');

      return result.rows.map(({ name, email }) => ({ name, email }));
    },
    close: () => activePool.end(),
  };
};

// In-memory directory - used in tests.
export const createMemoryDesklyDirectory = (rows = []) => ({
  fetchUsers: async () => rows.map((row) => ({ ...row })),
  close: async () => {},
});

let directory;

// Shared directory (one connection per process). null = disabled.
export const getDesklyDirectory = () => {
  if (directory === undefined) {
    directory = isDesklyDirectoryConfigured() ? createPostgresDesklyDirectory() : null;
  }

  return directory;
};

// Reset for tests.
export const resetDesklyDirectory = () => {
  directory = undefined;
};
