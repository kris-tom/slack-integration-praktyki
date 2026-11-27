import assert from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createSlackTokenManager } from '../../lib/slack-token.js';

describe('slack token manager', () => {
  const dirs = [];

  const tempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'deskly-token-'));
    dirs.push(dir);

    return dir;
  };

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns the seed access token without rotating', async () => {
    const manager = createSlackTokenManager({
      accessToken: 'xoxp-seed',
      refreshToken: 'xoxe-refresh',
      tokenPath: join(tempDir(), 'tokens.json'),
      envPath: join(tempDir(), '.env'),
      fetchImpl: async () => {
        throw new Error('should not rotate');
      },
    });

    assert.strictEqual(await manager.getAccessToken(), 'xoxp-seed');
  });

  it('rotates, persists the new pair and updates the env file', async () => {
    const dir = tempDir();
    const envPath = join(dir, '.env');
    const tokenPath = join(dir, 'tokens.json');
    writeFileSync(envPath, 'SLACK_USER_TOKEN=old\nOTHER=1\n');
    let body;
    const manager = createSlackTokenManager({
      accessToken: 'xoxp-old',
      refreshToken: 'xoxe-old',
      tokenPath,
      envPath,
      now: () => 1000,
      fetchImpl: async (_url, options) => {
        body = options.body;

        return {
          json: async () => ({ ok: true, access_token: 'xoxp-new', refresh_token: 'xoxe-new', expires_in: 3600 }),
        };
      },
    });

    const token = await manager.refresh();

    assert.strictEqual(token, 'xoxp-new');
    assert.strictEqual(body, 'refresh_token=xoxe-old');
    assert.deepStrictEqual(JSON.parse(readFileSync(tokenPath, 'utf8')), {
      accessToken: 'xoxp-new',
      refreshToken: 'xoxe-new',
      expiresAt: 1000 + 3600 * 1000,
    });
    const env = readFileSync(envPath, 'utf8');
    assert.match(env, /SLACK_USER_TOKEN=xoxp-new/);
    assert.match(env, /SLACK_USER_REFRESH_TOKEN=xoxe-new/);
    assert.match(env, /OTHER=1/);
  });

  it('rotates proactively when the stored token is about to expire', async () => {
    const dir = tempDir();
    const tokenPath = join(dir, 'tokens.json');
    writeFileSync(tokenPath, JSON.stringify({ accessToken: 'xoxp-old', refreshToken: 'xoxe-old', expiresAt: 5000 }));
    const manager = createSlackTokenManager({
      tokenPath,
      envPath: join(dir, '.env'),
      now: () => 4500,
      fetchImpl: async () => ({
        json: async () => ({ ok: true, access_token: 'xoxp-new', refresh_token: 'xoxe-new', expires_in: 3600 }),
      }),
    });

    assert.strictEqual(await manager.getAccessToken(), 'xoxp-new');
  });

  it('fails clearly when rotation is needed but no refresh token exists', async () => {
    const dir = tempDir();
    const manager = createSlackTokenManager({
      accessToken: 'xoxp-only',
      tokenPath: join(dir, 'tokens.json'),
      envPath: join(dir, '.env'),
    });

    await assert.rejects(() => manager.refresh(), /SLACK_USER_REFRESH_TOKEN/);
  });
});
