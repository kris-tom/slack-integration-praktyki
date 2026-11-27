import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));

describe('slack manifest', () => {
  it('escapes the /find command so mentions arrive as user IDs', () => {
    const command = manifest.features.slash_commands.find((entry) => entry.command === '/find');

    assert.ok(command);
    assert.strictEqual(command.should_escape, true);
  });

  it('requests the scopes needed by /find', () => {
    assert.ok(manifest.oauth_config.scopes.bot.includes('users:read'));
    assert.ok(manifest.oauth_config.scopes.bot.includes('commands'));
  });

  it('requests the email scope used to disambiguate duplicate names', () => {
    assert.ok(manifest.oauth_config.scopes.bot.includes('users:read.email'));
  });

  it('requests the user scope needed to set office statuses', () => {
    assert.ok(manifest.oauth_config.scopes.user.includes('users.profile:write'));
  });

  it('registers the /status-change command', () => {
    assert.ok(manifest.features.slash_commands.some((entry) => entry.command === '/status-change'));
  });

  it('does not register the Slack-reserved /status command', () => {
    assert.ok(!manifest.features.slash_commands.some((entry) => entry.command === '/status'));
  });

  it('does not ship sample placeholders', () => {
    assert.ok(!manifest.features.slash_commands.some((entry) => entry.command === '/sample-command'));
    assert.ok(!manifest.features.shortcuts);
  });
});
