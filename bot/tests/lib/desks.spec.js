import assert from 'node:assert';
import { afterEach, describe, it, mock } from 'node:test';
import { buildHeaders, fetchWithTimeout, normalizeName, resolveOffice } from '../../lib/desks.js';

describe('desk helpers', () => {
  afterEach(() => {
    mock.restoreAll();
    delete process.env.BACKEND_API_TOKEN;
    delete process.env.OKTA_ACCESS_TOKEN;
  });

  it('normalizes Polish characters and separators', () => {
    assert.strictEqual(normalizeName('Łukasz Żółć'), 'lukasz zolc');
    assert.strictEqual(normalizeName('  Jan   Kowalski '), 'jan kowalski');
    assert.strictEqual(normalizeName(undefined), '');
  });

  it('resolves an office from the command input', () => {
    assert.strictEqual(resolveOffice('Wrocław'), 'wroclaw');
    assert.strictEqual(resolveOffice('wroclaw'), 'wroclaw');
    assert.strictEqual(resolveOffice('zielona_gora'), 'zielona_gora');
    assert.strictEqual(resolveOffice('Zielona Góra'), 'zielona_gora');
    assert.strictEqual(resolveOffice('Poznań'), '');
    assert.strictEqual(resolveOffice(''), '');
  });

  it('builds an authorization header when a token is present', () => {
    process.env.BACKEND_API_TOKEN = 'token-123';

    assert.deepStrictEqual(buildHeaders(), { Accept: 'application/json', Authorization: 'Bearer token-123' });
  });

  it('passes an abort signal so slow requests can time out', async () => {
    let received;
    mock.method(globalThis, 'fetch', async (_url, options) => {
      received = options;

      return { ok: true, json: async () => ({}) };
    });

    await fetchWithTimeout('http://backend.test/desks/availability');

    assert.ok(received.signal instanceof AbortSignal);
  });
});
