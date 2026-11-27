import assert from 'node:assert';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { resetSlackTokenManager } from '../../lib/slack-token.js';
import { statusCommand } from '../../listeners/commands/status.js';

const statePath = join(tmpdir(), `deskly-status-test-${process.pid}.json`);
const tokenPath = join(tmpdir(), `deskly-token-test-${process.pid}.json`);
const userMapPath = join(tmpdir(), `deskly-user-map-test-${process.pid}.json`);

const run = async ({ text = '', members = [{ id: 'U1', real_name: 'Jan Kowalski' }] } = {}) => {
  const responses = [];
  const errors = [];

  await statusCommand({
    ack: async () => {},
    respond: async (payload) => responses.push(payload),
    client: {
      users: {
        list: async () => ({ members, response_metadata: {} }),
        profile: { set: async () => ({ ok: true }) },
      },
    },
    command: { text },
    logger: { error: (...args) => errors.push(args) },
  });

  return { responses, errors };
};

describe('status command', () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_BACKEND_URL = 'http://backend.test';
    process.env.SLACK_USER_TOKEN = 'xoxp-test';
    delete process.env.SLACK_USER_REFRESH_TOKEN;
    process.env.STATUS_STATE_PATH = statePath;
    process.env.STATUS_TOKEN_PATH = tokenPath;
    process.env.SLACK_USER_MAP_PATH = userMapPath;
    resetSlackTokenManager();

    mock.method(globalThis, 'fetch', async (url) => {
      const value = String(url);

      if (value.includes('/desks/map')) {
        const office = new URL(value).searchParams.get('office');

        return {
          ok: true,
          json: async () => ({ desks: office === 'wroclaw' ? [{ id: 'd1', office: 'wroclaw', floor: '1' }] : [] }),
        };
      }

      return {
        ok: true,
        json: async () => ({ desks: [{ id: 'd1', status: 'reserved', reservedBy: 'Jan Kowalski' }] }),
      };
    });
  });

  afterEach(() => {
    mock.restoreAll();
    delete process.env.NEXT_PUBLIC_BACKEND_URL;
    delete process.env.SLACK_USER_TOKEN;
    delete process.env.STATUS_SYNC_ENABLED;
    delete process.env.STATUS_STATE_PATH;
    delete process.env.STATUS_TOKEN_PATH;
    delete process.env.SLACK_USER_MAP_PATH;
    resetSlackTokenManager();
    rmSync(statePath, { force: true });
    rmSync(tokenPath, { force: true });
    rmSync(userMapPath, { force: true });
  });

  it('reports a summary after syncing', async () => {
    const { responses } = await run();

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /Office statuses synced/);
    assert.match(responses[0].text, /Set: 1 \(working from home: 0\), cleared: 0/);
  });

  it('reports working from home for members without a reservation', async () => {
    const { responses } = await run({
      members: [
        { id: 'U1', real_name: 'Jan Kowalski' },
        { id: 'U2', real_name: 'Anna Nowak' },
      ],
    });

    assert.match(responses[0].text, /Set: 2 \(working from home: 1\), cleared: 0/);
  });

  it('skips unchanged statuses without the force flag', async () => {
    writeFileSync(statePath, JSON.stringify({ U1: 'Wrocław · piętro 1' }));

    const { responses } = await run({
      members: [
        {
          id: 'U1',
          real_name: 'Jan Kowalski',
          profile: { status_text: 'Wrocław · piętro 1', status_emoji: ':office:' },
        },
      ],
    });

    assert.doesNotMatch(responses[0].text, /\(forced\)/);
    assert.match(responses[0].text, /Set: 0 \(working from home: 0\), cleared: 0/);
  });

  it('does not overwrite a status the user set themselves', async () => {
    const { responses } = await run({
      members: [
        {
          id: 'U1',
          real_name: 'Jan Kowalski',
          profile: { status_text: 'On vacation', status_emoji: ':palm_tree:' },
        },
      ],
    });

    assert.match(responses[0].text, /Set: 0 \(working from home: 0\), cleared: 0/);
  });

  it('re-applies unchanged statuses when the force flag is passed', async () => {
    writeFileSync(statePath, JSON.stringify({ U1: 'Wrocław · piętro 1' }));

    const { responses } = await run({ text: 'force' });

    assert.match(responses[0].text, /\(forced\)/);
    assert.match(responses[0].text, /Set: 1 \(working from home: 0\), cleared: 0/);
  });

  it('reports when status sync is disabled', async () => {
    process.env.STATUS_SYNC_ENABLED = 'false';

    const { responses } = await run();

    assert.match(responses[0].text, /disabled by STATUS_SYNC_ENABLED=false/);
  });

  it('reports a clear error when the user token is missing', async () => {
    delete process.env.SLACK_USER_TOKEN;

    const { responses } = await run();

    assert.match(responses[0].text, /SLACK_USER_TOKEN/);
  });
});
