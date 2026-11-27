import assert from 'node:assert';
import { afterEach, describe, it, mock } from 'node:test';
import { createMemoryDesklyDirectory } from '../../lib/deskly-directory.js';
import { createMemoryStatusStore } from '../../lib/status-store.js';
import { isStatusSyncEnabled, syncOfficeStatuses } from '../../lib/status-sync.js';
import { createMemoryUserMap } from '../../lib/user-map.js';

const availability = {
  desks: [
    { id: 'd1', status: 'reserved', reservedBy: 'Jan Kowalski' },
    { id: 'd2', status: 'available' },
  ],
};

const maps = {
  wroclaw: { desks: [{ id: 'd1', office: 'wroclaw', floor: '1' }] },
  zielona_gora: { desks: [{ id: 'd2', office: 'zielona_gora', floor: 'Floor 2' }] },
};

const mockBackend = (availabilityData = availability) => {
  mock.method(globalThis, 'fetch', async (url) => {
    const value = String(url);

    if (value.includes('/desks/map')) {
      const office = new URL(value).searchParams.get('office');

      return { ok: true, json: async () => maps[office] || { desks: [] } };
    }

    return { ok: true, json: async () => availabilityData };
  });
};

const mockSlack = ({ members = [] } = {}) => {
  const profileSets = [];
  const slackClient = {
    users: {
      list: async () => ({ members, response_metadata: { next_cursor: '' } }),
      profile: {
        set: async (args) => {
          profileSets.push(args);

          return { ok: true };
        },
      },
    },
  };

  return { slackClient, profileSets };
};

const sync = (args) =>
  syncOfficeStatuses({
    profileToken: 'xoxp-test',
    apiUrl: 'http://backend.test',
    date: '2026-11-16',
    sleep: async () => {},
    userMap: createMemoryUserMap(),
    ...args,
  });

describe('office status sync', () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it('treats STATUS_SYNC_ENABLED=false as disabled', () => {
    assert.strictEqual(isStatusSyncEnabled({}), true);
    assert.strictEqual(isStatusSyncEnabled({ STATUS_SYNC_ENABLED: 'false' }), false);
    assert.strictEqual(isStatusSyncEnabled({ STATUS_SYNC_ENABLED: 'FALSE' }), false);
    assert.strictEqual(isStatusSyncEnabled({ STATUS_SYNC_ENABLED: 'true' }), true);
  });

  it('does not call APIs when status sync is disabled', async () => {
    mockBackend();
    const { slackClient, profileSets } = mockSlack({ members: [{ id: 'U1', real_name: 'Jan Kowalski' }] });

    const result = await sync({ slackClient, store: createMemoryStatusStore(), enabled: false });

    assert.strictEqual(result.disabled, true);
    assert.strictEqual(result.updated, 0);
    assert.strictEqual(profileSets.length, 0);
  });

  it('sets statuses for matched users and stores the state', async () => {
    mockBackend();
    const store = createMemoryStatusStore();
    const { slackClient, profileSets } = mockSlack({ members: [{ id: 'U1', real_name: 'Jan Kowalski' }] });

    const result = await sync({ slackClient, store });

    assert.strictEqual(result.updated, 1);
    assert.strictEqual(result.cleared, 0);
    assert.strictEqual(result.matched, 1);
    assert.strictEqual(result.total, 1);
    assert.strictEqual(result.workingFromHome, 0);
    assert.deepStrictEqual(profileSets, [
      { token: 'xoxp-test', user: 'U1', profile: { status_text: 'Wrocław · piętro 1', status_emoji: ':office:' } },
    ]);
    assert.deepStrictEqual(store.snapshot(), { U1: 'Wrocław · piętro 1' });
  });

  it('does not touch unchanged statuses on the next run', async () => {
    mockBackend();
    const store = createMemoryStatusStore();

    await sync({ slackClient: mockSlack({ members: [{ id: 'U1', real_name: 'Jan Kowalski' }] }).slackClient, store });

    const second = mockSlack({
      members: [
        {
          id: 'U1',
          real_name: 'Jan Kowalski',
          profile: { status_text: 'Wrocław · piętro 1', status_emoji: ':office:' },
        },
      ],
    });
    const result = await sync({ slackClient: second.slackClient, store });

    assert.strictEqual(result.updated, 0);
    assert.strictEqual(second.profileSets.length, 0);
  });

  it('re-applies statuses when forced even if they are unchanged', async () => {
    mockBackend();
    const store = createMemoryStatusStore({ U1: 'Wrocław · piętro 1' });
    const { slackClient, profileSets } = mockSlack({ members: [{ id: 'U1', real_name: 'Jan Kowalski' }] });

    const result = await sync({ slackClient, store, force: true });

    assert.strictEqual(result.forced, true);
    assert.strictEqual(result.updated, 1);
    assert.strictEqual(profileSets.length, 1);
    assert.deepStrictEqual(store.snapshot(), { U1: 'Wrocław · piętro 1' });
  });

  it('clears statuses that are no longer backed by a reservation', async () => {
    mockBackend();
    const store = createMemoryStatusStore({ U9: 'Wrocław · piętro 1' });
    const { slackClient, profileSets } = mockSlack({ members: [{ id: 'U1', real_name: 'Jan Kowalski' }] });

    const result = await sync({ slackClient, store });

    assert.strictEqual(result.cleared, 1);
    assert.deepStrictEqual(profileSets, [
      { token: 'xoxp-test', user: 'U1', profile: { status_text: 'Wrocław · piętro 1', status_emoji: ':office:' } },
      { token: 'xoxp-test', user: 'U9', profile: { status_text: '', status_emoji: '' } },
    ]);
    assert.deepStrictEqual(store.snapshot(), { U1: 'Wrocław · piętro 1' });
  });

  it('sets working from home for managed users without a reservation', async () => {
    mockBackend();
    const store = createMemoryStatusStore();
    const { slackClient, profileSets } = mockSlack({
      members: [
        { id: 'U1', real_name: 'Jan Kowalski' },
        { id: 'U2', real_name: 'Anna Nowak' },
        { id: 'U3', is_bot: true, real_name: 'Deskly Bot' },
        { id: 'USLACKBOT', real_name: 'Slackbot' },
      ],
    });

    const result = await sync({ slackClient, store });

    assert.strictEqual(result.matched, 1);
    assert.strictEqual(result.workingFromHome, 1);
    assert.deepStrictEqual(profileSets, [
      { token: 'xoxp-test', user: 'U1', profile: { status_text: 'Wrocław · piętro 1', status_emoji: ':office:' } },
      {
        token: 'xoxp-test',
        user: 'U2',
        profile: { status_text: 'Working from home', status_emoji: ':house_with_garden:' },
      },
    ]);
    assert.deepStrictEqual(store.snapshot(), { U1: 'Wrocław · piętro 1', U2: 'Working from home' });
  });

  it('does not re-send unchanged working from home statuses', async () => {
    mockBackend();
    const store = createMemoryStatusStore();

    await sync({ slackClient: mockSlack({ members: [{ id: 'U2', real_name: 'Anna Nowak' }] }).slackClient, store });

    const second = mockSlack({
      members: [
        {
          id: 'U2',
          real_name: 'Anna Nowak',
          profile: { status_text: 'Working from home', status_emoji: ':house_with_garden:' },
        },
      ],
    });
    const result = await sync({ slackClient: second.slackClient, store });

    assert.strictEqual(result.updated, 0);
    assert.strictEqual(result.workingFromHome, 1);
    assert.strictEqual(second.profileSets.length, 0);
  });

  it('switches an office status to working from home when the reservation disappears', async () => {
    mockBackend();
    const store = createMemoryStatusStore();

    await sync({ slackClient: mockSlack({ members: [{ id: 'U1', real_name: 'Jan Kowalski' }] }).slackClient, store });

    mock.restoreAll();
    mockBackend({ desks: [{ id: 'd1', status: 'available' }] });

    const second = mockSlack({
      members: [
        {
          id: 'U1',
          real_name: 'Jan Kowalski',
          profile: { status_text: 'Wrocław · piętro 1', status_emoji: ':office:' },
        },
      ],
    });
    const result = await sync({ slackClient: second.slackClient, store });

    assert.strictEqual(result.updated, 1);
    assert.strictEqual(result.workingFromHome, 1);
    assert.deepStrictEqual(second.profileSets, [
      {
        token: 'xoxp-test',
        user: 'U1',
        profile: { status_text: 'Working from home', status_emoji: ':house_with_garden:' },
      },
    ]);
    assert.deepStrictEqual(store.snapshot(), { U1: 'Working from home' });
  });

  it('does not overwrite a status the user set themselves', async () => {
    mockBackend();
    const store = createMemoryStatusStore();
    const { slackClient, profileSets } = mockSlack({
      members: [
        {
          id: 'U1',
          real_name: 'Jan Kowalski',
          profile: { status_text: 'In a meeting', status_emoji: ':calendar:' },
        },
      ],
    });

    const result = await sync({ slackClient, store });

    assert.strictEqual(result.updated, 0);
    assert.strictEqual(result.cleared, 0);
    assert.deepStrictEqual(profileSets, []);
    assert.deepStrictEqual(store.snapshot(), {});
  });

  it('keeps managing its own status even when other users have personal statuses', async () => {
    mockBackend();
    const store = createMemoryStatusStore();
    const { slackClient, profileSets } = mockSlack({
      members: [
        {
          id: 'U1',
          real_name: 'Jan Kowalski',
          profile: { status_text: 'On vacation', status_emoji: ':palm_tree:' },
        },
        { id: 'U2', real_name: 'Anna Nowak' },
      ],
    });

    const result = await sync({ slackClient, store });

    assert.strictEqual(result.matched, 1);
    assert.deepStrictEqual(profileSets, [
      {
        token: 'xoxp-test',
        user: 'U2',
        profile: { status_text: 'Working from home', status_emoji: ':house_with_garden:' },
      },
    ]);
    assert.deepStrictEqual(store.snapshot(), { U2: 'Working from home' });
  });

  it('refreshes the token and retries when Slack rejects it', async () => {
    mockBackend();
    const store = createMemoryStatusStore();
    const profileSets = [];
    let refreshed = 0;
    const slackClient = {
      users: {
        list: async () => ({ members: [{ id: 'U1', real_name: 'Jan Kowalski' }], response_metadata: {} }),
        profile: {
          set: async (args) => {
            profileSets.push(args);

            if (args.token === 'xoxp-expired') {
              const error = new Error('token_expired');
              error.data = { error: 'token_expired' };

              throw error;
            }

            return { ok: true };
          },
        },
      },
    };

    const result = await sync({
      slackClient,
      store,
      getProfileToken: async () => 'xoxp-expired',
      refreshProfileToken: async () => {
        refreshed += 1;

        return 'xoxp-fresh';
      },
    });

    assert.strictEqual(refreshed, 1);
    assert.strictEqual(result.updated, 1);
    assert.deepStrictEqual(profileSets.at(-1).token, 'xoxp-fresh');
  });

  it('records the discovered Slack/Deskly connection in the user map', async () => {
    mockBackend();
    const store = createMemoryStatusStore();
    const userMap = createMemoryUserMap();
    const { slackClient } = mockSlack({
      members: [{ id: 'U1', real_name: 'Jan Kowalski', name: 'jan.kowalski' }],
    });

    await sync({ slackClient, store, userMap });

    const saved = userMap.snapshot().connections['jan kowalski'];

    assert.strictEqual(saved.slackUserId, 'U1');
    assert.deepStrictEqual(saved.slackNames, ['Jan Kowalski', 'jan.kowalski']);
  });

  it('matches through a saved connection even when the Slack name changed', async () => {
    mockBackend();
    const store = createMemoryStatusStore();
    const userMap = createMemoryUserMap({
      connections: {
        'jan kowalski': {
          desklyName: 'Jan Kowalski',
          slackUserId: 'U1',
          slackNames: ['Jan Kowalski'],
          linkedAt: '2026-11-01T09:00:00.000Z',
        },
      },
    });
    const { slackClient, profileSets } = mockSlack({ members: [{ id: 'U1', real_name: 'Jan Nowak' }] });

    const result = await sync({ slackClient, store, userMap });

    assert.strictEqual(result.matched, 1);
    assert.deepStrictEqual(profileSets, [
      { token: 'xoxp-test', user: 'U1', profile: { status_text: 'Wrocław · piętro 1', status_emoji: ':office:' } },
    ]);
  });

  it('skips ambiguous names instead of guessing the first Slack user', async () => {
    mockBackend();
    const store = createMemoryStatusStore();
    const { slackClient, profileSets } = mockSlack({
      members: [
        { id: 'U1', real_name: 'Jan Kowalski', name: 'jankowalski' },
        { id: 'U2', real_name: 'Jan Kowalski', name: 'jan.kowalski' },
      ],
    });

    const result = await sync({ slackClient, store });

    assert.strictEqual(result.matched, 0);
    assert.strictEqual(result.workingFromHome, 0);
    assert.deepStrictEqual(result.ambiguous, [
      { name: 'Jan Kowalski', slackUserIds: ['U1', 'U2'], reason: 'no-deskly-email' },
    ]);
    assert.deepStrictEqual(result.unmatched, []);
    assert.deepStrictEqual(profileSets, []);
    assert.deepStrictEqual(store.snapshot(), {});
  });

  it('resolves a duplicate name through the Deskly email', async () => {
    mockBackend();
    const store = createMemoryStatusStore();
    const { slackClient, profileSets } = mockSlack({
      members: [
        { id: 'U1', real_name: 'Jan Kowalski', profile: { email: 'jan.kowalski@example.com' } },
        { id: 'U2', real_name: 'Jan Kowalski', profile: { email: 'j.kowalski@example.com' } },
      ],
    });
    const desklyDirectory = createMemoryDesklyDirectory([{ name: 'Jan Kowalski', email: 'j.kowalski@example.com' }]);

    const result = await sync({ slackClient, store, desklyDirectory });

    assert.strictEqual(result.matched, 1);
    assert.strictEqual(result.emailResolved, 1);
    assert.deepStrictEqual(result.ambiguous, []);
    assert.deepStrictEqual(profileSets, [
      { token: 'xoxp-test', user: 'U2', profile: { status_text: 'Wrocław · piętro 1', status_emoji: ':office:' } },
      {
        token: 'xoxp-test',
        user: 'U1',
        profile: { status_text: 'Working from home', status_emoji: ':house_with_garden:' },
      },
    ]);
  });

  it('keeps the name ambiguous when the email source is unavailable', async () => {
    mockBackend();
    const store = createMemoryStatusStore();
    const { slackClient } = mockSlack({
      members: [
        { id: 'U1', real_name: 'Jan Kowalski', profile: { email: 'jan.kowalski@example.com' } },
        { id: 'U2', real_name: 'Jan Kowalski', profile: { email: 'j.kowalski@example.com' } },
      ],
    });

    const result = await sync({ slackClient, store });

    assert.strictEqual(result.matched, 0);
    assert.strictEqual(result.emailResolved, 0);
    assert.strictEqual(result.ambiguous.length, 1);
  });

  it('does not clear a status of an ambiguous user', async () => {
    mockBackend();
    const store = createMemoryStatusStore({ U1: 'Wrocław · piętro 1' });
    const { slackClient, profileSets } = mockSlack({
      members: [
        { id: 'U1', real_name: 'Jan Kowalski' },
        { id: 'U2', real_name: 'Jan Kowalski' },
      ],
    });

    const result = await sync({ slackClient, store });

    assert.deepStrictEqual(profileSets, []);
    assert.deepStrictEqual(store.snapshot(), { U1: 'Wrocław · piętro 1' });
    assert.strictEqual(result.ambiguous.length, 1);
  });

  it('resolves an ambiguous name through a saved connection', async () => {
    mockBackend();
    const store = createMemoryStatusStore();
    const userMap = createMemoryUserMap({
      connections: {
        'jan kowalski': {
          desklyName: 'Jan Kowalski',
          slackUserId: 'U2',
          slackNames: ['Jan Kowalski'],
          linkedAt: '2026-11-01T09:00:00.000Z',
        },
      },
    });
    const { slackClient, profileSets } = mockSlack({
      members: [
        { id: 'U1', real_name: 'Jan Kowalski' },
        { id: 'U2', real_name: 'Jan Kowalski' },
      ],
    });

    const result = await sync({ slackClient, store, userMap });

    assert.strictEqual(result.matched, 1);
    assert.deepStrictEqual(result.ambiguous, []);
    assert.deepStrictEqual(profileSets, [
      { token: 'xoxp-test', user: 'U2', profile: { status_text: 'Wrocław · piętro 1', status_emoji: ':office:' } },
      {
        token: 'xoxp-test',
        user: 'U1',
        profile: { status_text: 'Working from home', status_emoji: ':house_with_garden:' },
      },
    ]);
  });

  it('throws a clear error when the user token is missing', async () => {
    await assert.rejects(
      () =>
        syncOfficeStatuses({
          slackClient: {},
          apiUrl: 'http://backend.test',
          store: createMemoryStatusStore(),
        }),
      /SLACK_USER_TOKEN/,
    );
  });
});
