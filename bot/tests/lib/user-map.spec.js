import assert from 'node:assert';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { normalizeName } from '../../lib/desks.js';
import { buildUserMapIndex, createFileUserMap, createMemoryUserMap, recordConnections } from '../../lib/user-map.js';

const mapPath = join(tmpdir(), `deskly-user-map-test-${process.pid}.json`);

const connection = (overrides = {}) => ({
  desklyName: 'Jan Kowalski',
  slackUserId: 'U1',
  slackNames: ['Jan Kowalski'],
  linkedAt: '2026-11-17T09:00:00.000Z',
  ...overrides,
});

describe('slack <-> deskly user map', () => {
  afterEach(() => {
    rmSync(mapPath, { force: true });
  });

  it('indexes connections by key, deskly name and slack aliases', () => {
    const userMap = createMemoryUserMap({
      connections: {
        'jan kowalski': connection({ slackNames: ['Jan Kowalski', 'jan.kowalski'] }),
      },
    });

    const index = buildUserMapIndex(userMap.read());

    assert.strictEqual(index.get(normalizeName('jan kowalski')), 'U1');
    assert.strictEqual(index.get(normalizeName('jan.kowalski')), 'U1');
    assert.strictEqual(index.get(normalizeName('Jan Kowalski')), 'U1');
  });

  it('ignores connections without a Slack user id', () => {
    const userMap = createMemoryUserMap({ connections: { 'jan kowalski': { desklyName: 'Jan Kowalski' } } });

    assert.strictEqual(buildUserMapIndex(userMap.read()).size, 0);
  });

  it('records a new connection together with the Slack aliases', () => {
    const userMap = createMemoryUserMap();
    const next = recordConnections({
      userMap: userMap.read(),
      matches: [{ slackUserId: 'U1', name: 'Jan Kowalski' }],
      slackUsers: [{ id: 'U1', real_name: 'Jan Kowalski', name: 'jan.kowalski' }],
      now: () => '2026-11-17T09:00:00.000Z',
    });

    assert.deepStrictEqual(next.connections['jan kowalski'], {
      desklyName: 'Jan Kowalski',
      slackUserId: 'U1',
      slackNames: ['Jan Kowalski', 'jan.kowalski'],
      linkedAt: '2026-11-17T09:00:00.000Z',
    });
    assert.strictEqual(next.updatedAt, '2026-11-17T09:00:00.000Z');
  });

  it('keeps the first link date and merges new aliases for the same user', () => {
    const userMap = createMemoryUserMap({
      connections: { 'jan kowalski': connection({ slackNames: ['Jan Kowalski'] }) },
    });

    const next = recordConnections({
      userMap: userMap.read(),
      matches: [{ slackUserId: 'U1', name: 'Jan Kowalski' }],
      slackUsers: [{ id: 'U1', name: 'jan.kowalski' }],
      now: () => '2026-11-18T09:00:00.000Z',
    });

    assert.deepStrictEqual(next.connections['jan kowalski'].slackNames, ['Jan Kowalski', 'jan.kowalski']);
    assert.strictEqual(next.connections['jan kowalski'].linkedAt, '2026-11-17T09:00:00.000Z');
  });

  it('does not touch the map when there is nothing new to record', () => {
    const userMap = createMemoryUserMap({
      connections: { 'jan kowalski': connection({ slackNames: ['Jan Kowalski'] }) },
    });
    const before = userMap.read();

    const next = recordConnections({
      userMap: before,
      matches: [{ slackUserId: 'U1', name: 'Jan Kowalski' }],
      slackUsers: [{ id: 'U1', real_name: 'Jan Kowalski' }],
      now: () => '2026-11-18T09:00:00.000Z',
    });

    assert.deepStrictEqual(next, before);
  });

  it('re-links a name to a different Slack user', () => {
    const userMap = createMemoryUserMap({ connections: { 'jan kowalski': connection() } });

    const next = recordConnections({
      userMap: userMap.read(),
      matches: [{ slackUserId: 'U2', name: 'Jan Kowalski' }],
      slackUsers: [{ id: 'U2', real_name: 'Jan Kowalski' }],
      now: () => '2026-11-18T09:00:00.000Z',
    });

    assert.strictEqual(next.connections['jan kowalski'].slackUserId, 'U2');
    assert.strictEqual(next.connections['jan kowalski'].linkedAt, '2026-11-17T09:00:00.000Z');
  });

  it('round-trips through a file', () => {
    const store = createFileUserMap(mapPath);
    const next = recordConnections({
      userMap: store.read(),
      matches: [{ slackUserId: 'U1', name: 'Jan Kowalski' }],
      slackUsers: [{ id: 'U1', real_name: 'Jan Kowalski' }],
      now: () => '2026-11-17T09:00:00.000Z',
    });

    store.write(next);

    assert.deepStrictEqual(createFileUserMap(mapPath).read(), next);
  });

  it('returns an empty map when the file is missing or broken', () => {
    assert.deepStrictEqual(createFileUserMap(mapPath).read(), { version: 1, updatedAt: null, connections: {} });
  });
});
