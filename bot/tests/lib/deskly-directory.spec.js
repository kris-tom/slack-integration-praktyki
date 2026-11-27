import assert from 'node:assert';
import { afterEach, describe, it } from 'node:test';
import {
  createMemoryDesklyDirectory,
  createPostgresDesklyDirectory,
  getDesklyDirectory,
  isDesklyDirectoryConfigured,
  resetDesklyDirectory,
} from '../../lib/deskly-directory.js';

describe('deskly directory', () => {
  afterEach(() => {
    delete process.env.POSTGRES_HOST;
    resetDesklyDirectory();
  });

  it('is disabled until POSTGRES_HOST is set', () => {
    assert.strictEqual(isDesklyDirectoryConfigured({}), false);
    assert.strictEqual(isDesklyDirectoryConfigured({ POSTGRES_HOST: 'localhost' }), true);
  });

  it('returns null when the directory is not configured', () => {
    resetDesklyDirectory();

    assert.strictEqual(getDesklyDirectory(), null);
  });

  it('returns a shared directory once POSTGRES_HOST is set', () => {
    process.env.POSTGRES_HOST = 'localhost';
    resetDesklyDirectory();

    const first = getDesklyDirectory();

    assert.ok(first);
    assert.strictEqual(getDesklyDirectory(), first);
  });

  it('reads name and email pairs through the pool', async () => {
    const queries = [];
    const pool = {
      query: async (sql) => {
        queries.push(sql);

        return { rows: [{ name: 'Jan Kowalski', email: 'jan.kowalski@example.com' }] };
      },
      end: async () => {},
    };

    const directory = createPostgresDesklyDirectory({ pool });
    const users = await directory.fetchUsers();

    assert.deepStrictEqual(users, [{ name: 'Jan Kowalski', email: 'jan.kowalski@example.com' }]);
    assert.match(queries[0], /SELECT name, email FROM users/i);
  });

  it('serves rows from memory and hands out copies', async () => {
    const directory = createMemoryDesklyDirectory([{ name: 'Jan Kowalski', email: 'jan@example.com' }]);
    const users = await directory.fetchUsers();

    users[0].email = 'changed@example.com';

    assert.deepStrictEqual(await directory.fetchUsers(), [{ name: 'Jan Kowalski', email: 'jan@example.com' }]);
  });
});
