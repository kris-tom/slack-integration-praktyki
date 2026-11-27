import assert from 'node:assert';
import { describe, it } from 'node:test';
import { createSlackDirectory } from '../../lib/slack-directory.js';

const member = { id: 'U1', name: 'kdlugosz', real_name: 'Krzysztof Długosz' };

describe('slack directory', () => {
  it('caches users.list for the ttl', async () => {
    let clock = 0;
    let listCalls = 0;
    const client = {
      users: {
        list: async () => {
          listCalls += 1;

          return { members: [member], response_metadata: {} };
        },
      },
    };
    const directory = createSlackDirectory({ client, ttlMs: 1000, now: () => clock });

    assert.deepStrictEqual(await directory.getMembers(), [member]);
    clock = 999;
    assert.deepStrictEqual(await directory.getMembers(), [member]);
    assert.strictEqual(listCalls, 1);

    clock = 1000;
    assert.deepStrictEqual(await directory.getMembers(), [member]);
    assert.strictEqual(listCalls, 2);
  });

  it('reuses stale members when users.list fails', async () => {
    let clock = 0;
    let listCalls = 0;
    const client = {
      users: {
        list: async () => {
          listCalls += 1;

          if (listCalls > 1) {
            throw new Error('ratelimited');
          }

          return { members: [member], response_metadata: {} };
        },
      },
    };
    const directory = createSlackDirectory({ client, ttlMs: 1000, now: () => clock });

    await directory.getMembers();
    clock = 2000;

    assert.deepStrictEqual(await directory.getMembers(), [member]);
    assert.strictEqual(listCalls, 2);
  });

  it('caches users.info and adds the user to members', async () => {
    let infoCalls = 0;
    const client = {
      users: {
        list: async () => ({ members: [], response_metadata: {} }),
        info: async ({ user }) => {
          infoCalls += 1;

          return { user: { ...member, id: user } };
        },
      },
    };
    const directory = createSlackDirectory({ client });

    await directory.getMembers();
    assert.deepStrictEqual(await directory.getUser('U1'), member);
    assert.deepStrictEqual(await directory.getUser('U1'), member);
    assert.strictEqual(infoCalls, 1);
    assert.deepStrictEqual(await directory.getMembers(), [member]);
  });

  it('shares one in-flight users.list request', async () => {
    let release;
    let listCalls = 0;
    const client = {
      users: {
        list: async () => {
          listCalls += 1;
          await new Promise((resolve) => {
            release = resolve;
          });

          return { members: [member], response_metadata: {} };
        },
      },
    };
    const directory = createSlackDirectory({ client });
    const pending = Promise.all([directory.getMembers(), directory.getMembers()]);

    release();
    assert.deepStrictEqual(await pending, [[member], [member]]);
    assert.strictEqual(listCalls, 1);
  });
});
