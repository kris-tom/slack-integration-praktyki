import assert from 'node:assert';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { zonedDateString } from '../../lib/schedule.js';
import { createMemoryUserMap } from '../../lib/user-map.js';
import {
  extractHandle,
  extractMentionId,
  extractName,
  findUser,
  normalizeName,
} from '../../listeners/commands/find.js';

const availability = {
  desks: [
    { id: 'desk-1', status: 'reserved', reservedBy: 'Krzysztof Długosz' },
    { id: 'desk-2', status: 'available' },
  ],
};

const maps = {
  desks: [
    { id: 'desk-1', floor: '2', office: 'zielona_gora' },
    { id: 'desk-2', floor: 'Floor 1', office: 'wroclaw' },
    { id: 'desk-3', floor: '3', office: 'zielona_gora' },
  ],
};

const isoDate = (date) => date.toISOString().slice(0, 10);

const dateFromToday = (days) => {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + days);

  return date;
};

const firstDateMatching = (predicate) => {
  for (let days = 1; days <= 14; days += 1) {
    const date = dateFromToday(days);

    if (predicate(date.getUTCDay())) {
      return isoDate(date);
    }
  }

  return isoDate(dateFromToday(1));
};

const nextOfficeDay = () => firstDateMatching((day) => day !== 0 && day !== 6);

const nextWeekendDay = () => firstDateMatching((day) => day === 0 || day === 6);

const shiftIsoDate = (isoDateValue, days) => {
  const date = new Date(`${isoDateValue}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);

  return isoDate(date);
};

const searchPayload = ({ availabilityByDate, startDate, endDate }) => {
  const reservations = [];
  const recurring = new Map();

  for (let date = startDate; date <= endDate; date = shiftIsoDate(date, 1)) {
    const payload = availabilityByDate[date] || availability;

    for (const desk of payload.desks || []) {
      const details = maps.desks.find((entry) => String(entry.id) === String(desk.id)) || {};
      const row = {
        desk_id: desk.id,
        date,
        office: details.office || '',
        floor: details.floor || '',
        user_name: desk.reservedBy || '',
      };

      if (desk.recurring) {
        const key = String(desk.id);

        if (!recurring.has(key)) {
          recurring.set(key, { ...row, daysOfWeek: [] });
        }

        recurring.get(key).daysOfWeek.push(new Date(`${date}T00:00:00.000Z`).getUTCDay());
      } else {
        reservations.push(row);
      }
    }
  }

  return { reservations, recurringReservations: [...recurring.values()] };
};

const mockBackend = ({ availabilityByDate = {}, searchStatus = 200 } = {}) => {
  mock.method(globalThis, 'fetch', async (url) => {
    const value = String(url);

    if (value.includes('/search/reservations')) {
      if (searchStatus !== 200) {
        return { ok: false, status: searchStatus };
      }

      const params = new URL(value).searchParams;

      return {
        ok: true,
        json: async () =>
          searchPayload({
            availabilityByDate,
            startDate: params.get('startDate'),
            endDate: params.get('endDate'),
          }),
      };
    }

    if (value.includes('/desks/availability')) {
      const date = new URL(value).searchParams.get('date');

      return { ok: true, json: async () => availabilityByDate[date] || availability };
    }

    return { ok: true, json: async () => maps };
  });
};

const mockSlackClient = ({ user, error, members, listError } = {}) => ({
  users: {
    info: async ({ user: userId }) => {
      if (error) {
        throw error;
      }

      return { user: { id: userId, ...user } };
    },
    list: async () => {
      if (listError) {
        throw listError;
      }

      return { members: members || [], response_metadata: {} };
    },
  },
});

const runFind = async ({ text, client, responses = [], errors = [], userMap, userId }) => {
  await findUser({
    ack: async () => {},
    command: { text, user_id: userId },
    client,
    respond: async (payload) => responses.push(payload),
    logger: { error: (...args) => errors.push(args) },
    userMap,
  });

  return { responses, errors };
};

describe('find command', () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_BACKEND_URL = 'http://backend.test';
  });

  afterEach(() => {
    mock.restoreAll();
    delete process.env.NEXT_PUBLIC_BACKEND_URL;
    delete process.env.BACKEND_API_TOKEN;
    delete process.env.OKTA_ACCESS_TOKEN;
  });

  it('normalizes names and extracts the name from the mention', () => {
    assert.strictEqual(normalizeName('Krzysztof Długosz'), 'krzysztof dlugosz');
    assert.strictEqual(normalizeName('krzysztof.dlugosz'), 'krzysztof dlugosz');
    assert.strictEqual(extractName('@Jan Kowalski'), 'Jan Kowalski');
    assert.strictEqual(extractName('  @Jan Kowalski  '), 'Jan Kowalski');
    assert.strictEqual(extractName('<@U123|Jan Kowalski>'), 'Jan Kowalski');
    assert.strictEqual(extractName('<@U123>'), '');
    assert.strictEqual(extractMentionId('<@U123>'), 'U123');
    assert.strictEqual(extractMentionId('<@U123|Jan Kowalski>'), 'U123');
    assert.strictEqual(extractMentionId('@Jan Kowalski'), '');
  });

  it('parses mentions that are surrounded by extra text or repeated', () => {
    assert.strictEqual(extractMentionId('please <@U123> thanks'), 'U123');
    assert.strictEqual(extractMentionId('<@U123> <@U456>'), 'U123');
    assert.strictEqual(extractName('please <@U123|Jan Kowalski> thanks'), 'Jan Kowalski');
    assert.strictEqual(extractName('please <@U123> thanks'), '');
  });

  it('extracts a bare handle but not a name with a space', () => {
    assert.strictEqual(extractHandle('@jankowalski'), 'jankowalski');
    assert.strictEqual(extractHandle('  @krzysztof.dlugosz  '), 'krzysztof.dlugosz');
    assert.strictEqual(extractHandle('@Jan Kowalski'), '');
    assert.strictEqual(extractHandle('Jan Kowalski'), '');
    assert.strictEqual(extractHandle('<@U123>'), '');
  });

  it('resolves a handle mention through the Slack directory', async () => {
    mockBackend();

    const { responses } = await runFind({
      text: '@kd',
      client: mockSlackClient({ members: [{ id: 'U123', name: 'kd', real_name: 'Krzysztof Długosz' }] }),
    });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /Reservations for <@U123>/);
  });

  it('asks for a mention when two Slack users share the same name', async () => {
    mockBackend();

    const { responses } = await runFind({
      text: 'Jan Kowalski',
      client: mockSlackClient({
        members: [
          { id: 'U1', name: 'jankowalski', real_name: 'Jan Kowalski' },
          { id: 'U2', name: 'jan.kowalski', real_name: 'Jan Kowalski' },
        ],
      }),
    });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /More than one Slack user is named "Jan Kowalski"/);
    assert.match(responses[0].text, /@jankowalski/);
    assert.match(responses[0].text, /@jan\.kowalski/);
    assert.match(responses[0].text, /\/find @jankowalski/);
  });

  it('uses the handle to pick between users with the same name', async () => {
    mockBackend();

    const { responses } = await runFind({
      text: '@jan.kowalski',
      client: mockSlackClient({
        members: [
          { id: 'U1', name: 'jankowalski', real_name: 'Jan Kowalski' },
          { id: 'U2', name: 'jan.kowalski', real_name: 'Jan Kowalski' },
        ],
      }),
    });

    assert.strictEqual(responses.length, 1);
    assert.doesNotMatch(responses[0].text, /More than one Slack user/);
    assert.match(responses[0].text, /User <@U2> has no desk reservation/);
  });

  it('falls back to the name when the Slack directory is unavailable', async () => {
    mockBackend();

    const { responses } = await runFind({
      text: '@Krzysztof Długosz',
      client: mockSlackClient({ listError: new Error('missing_scope') }),
    });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /Reservations for Krzysztof Długosz/);
  });

  it('finds a reservation for a full name mention', async () => {
    mockBackend();

    const { responses } = await runFind({ text: '@Krzysztof Długosz' });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /Reservations for Krzysztof Długosz/);
    assert.match(responses[0].text, /User: Krzysztof Długosz/);
    assert.match(responses[0].text, /Office: Zielona Góra, Floor 2/);
  });

  it('finds the caller with /find me using the Slack profile name', async () => {
    mockBackend();

    const { responses } = await runFind({
      text: 'me',
      userId: 'U1',
      client: mockSlackClient({
        user: { name: 'kdlugosz', real_name: 'Krzysztof Długosz' },
        members: [{ id: 'U1', name: 'kdlugosz', real_name: 'Krzysztof Długosz' }],
      }),
    });

    assert.match(responses[0].text, /Reservations for <@U1>/);
    assert.match(responses[0].text, /Office: Zielona Góra, Floor 2/);
  });

  it('finds the caller with /find me tomorrow', async () => {
    mockBackend({
      availabilityByDate: {
        [nextOfficeDay()]: { desks: [{ id: 'desk-1', status: 'reserved', reservedBy: 'Krzysztof Długosz' }] },
      },
    });

    const { responses } = await runFind({
      text: 'me tomorrow',
      userId: 'U1',
      client: mockSlackClient({ user: { name: 'kdlugosz', real_name: 'Krzysztof Długosz' } }),
    });

    assert.match(responses[0].text, new RegExp(nextOfficeDay()));
    assert.match(responses[0].text, /Reservations for <@U1>/);
  });

  it('ignores case, Polish characters and separators', async () => {
    mockBackend();

    const { responses } = await runFind({ text: '@krzysztof.dlugosz' });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /Reservations for Krzysztof Długosz/);
  });

  it('finds a reservation when Slack keeps the escaped mention label', async () => {
    mockBackend();

    const { responses } = await runFind({ text: '<@U123|Krzysztof Długosz>' });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /Reservations for <@U123>/);
  });

  it('resolves a bare mention through the Slack users.info API', async () => {
    mockBackend();

    const { responses } = await runFind({
      text: '<@U123>',
      client: mockSlackClient({ user: { real_name: 'Krzysztof Długosz' } }),
    });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /Reservations for <@U123>/);
    assert.match(responses[0].text, /User: <@U123>/);
  });

  it('prefers the Slack real name over the mention label', async () => {
    mockBackend();

    const { responses } = await runFind({
      text: '<@U123|oliwer.pawelski>',
      client: mockSlackClient({ user: { real_name: 'Krzysztof Długosz' } }),
    });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /Reservations for <@U123>/);
  });

  it('matches the reservation using the Slack login when there is no real name', async () => {
    mockBackend();

    const { responses } = await runFind({
      text: '<@U123>',
      client: mockSlackClient({ user: { name: 'krzysztof.dlugosz', profile: {} } }),
    });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /Reservations for <@U123>/);
  });

  it('uses the first mention when several are provided', async () => {
    mockBackend();

    const { responses } = await runFind({
      text: '<@U123> <@U456>',
      client: mockSlackClient({ user: { real_name: 'Krzysztof Długosz' } }),
    });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /<@U123>/);
    assert.ok(!responses[0].text.includes('<@U456>'));
  });

  it('falls back to the mention label when users.info fails', async () => {
    mockBackend();

    const { responses, errors } = await runFind({
      text: '<@U123|Krzysztof Długosz>',
      client: mockSlackClient({ error: new Error('missing_scope') }),
    });

    assert.strictEqual(errors.length, 1);
    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /Reservations for <@U123>/);
  });

  it('asks for the users:read scope when a bare mention cannot be resolved', async () => {
    mockBackend();

    const { responses } = await runFind({
      text: '<@U123>',
      client: mockSlackClient({ error: new Error('missing_scope') }),
    });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /couldn't look up <@U123>/);
    assert.match(responses[0].text, /users:read/);
  });

  it('reports when the user has no reservation', async () => {
    mockBackend();

    const { responses } = await runFind({ text: '@Jan Kowalski' });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /User Jan Kowalski has no desk reservation/);
    assert.ok(!responses[0].text.includes('@Jan Kowalski'));
    assert.ok(!responses[0].text.includes('Next office day'));
  });

  it('includes the mention when the user has no reservation', async () => {
    mockBackend();

    const { responses } = await runFind({
      text: '<@U123>',
      client: mockSlackClient({ user: { real_name: 'Jan Kowalski' } }),
    });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /User <@U123> has no desk reservation/);
  });

  it('reports the next office day when a later office day has a reservation', async () => {
    mockBackend({
      availabilityByDate: {
        [nextOfficeDay()]: { desks: [{ id: 'desk-2', status: 'reserved', reservedBy: 'Jan Kowalski' }] },
      },
    });

    const { responses } = await runFind({ text: '@Jan Kowalski' });

    assert.strictEqual(responses.length, 1);
    assert.match(
      responses[0].text,
      /User Jan Kowalski has no desk reservation for today, or is not present at the office\./,
    );
    assert.match(responses[0].text, /Next office day: .* \(Wrocław, Floor 1\)\./);
  });

  it('skips weekend days when looking for the next office day', async () => {
    mockBackend({
      availabilityByDate: {
        [nextWeekendDay()]: { desks: [{ id: 'desk-2', status: 'reserved', reservedBy: 'Jan Kowalski' }] },
      },
    });

    const { responses } = await runFind({ text: '@Jan Kowalski' });

    assert.strictEqual(responses.length, 1);
    assert.ok(!responses[0].text.includes('Next office day'));
  });

  it('includes recurring reservations without showing a type', async () => {
    mockBackend({
      availabilityByDate: {
        [zonedDateString()]: {
          desks: [{ id: 'desk-3', status: 'available', reservedBy: 'Jan Kowalski', recurring: true }],
        },
      },
    });

    const { responses } = await runFind({ text: '@Jan Kowalski' });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /Reservations for Jan Kowalski/);
    assert.match(responses[0].text, /Office: Zielona Góra, Floor 3/);
    assert.doesNotMatch(responses[0].text, /Type:/);
  });

  it('omits the next office day when nothing is booked ahead', async () => {
    mockBackend();

    const { responses } = await runFind({ text: '@Jan Kowalski' });

    assert.strictEqual(responses.length, 1);
    assert.ok(!responses[0].text.includes('Next office day'));
  });

  it('saves the Slack/Deskly connection after resolving a user', async () => {
    mockBackend();
    const userMap = createMemoryUserMap();

    await runFind({
      text: '<@U123>',
      client: mockSlackClient({
        user: { real_name: 'Krzysztof Długosz', name: 'krzysztof.dlugosz' },
        members: [{ id: 'U123', real_name: 'Krzysztof Długosz', name: 'krzysztof.dlugosz' }],
      }),
      userMap,
    });

    const saved = userMap.snapshot().connections['krzysztof dlugosz'];

    assert.strictEqual(saved.slackUserId, 'U123');
    assert.deepStrictEqual(saved.slackNames, ['Krzysztof Długosz', 'krzysztof.dlugosz']);
  });

  it('uses the saved connection when the Slack directory is unavailable', async () => {
    mockBackend();
    const userMap = createMemoryUserMap({
      connections: {
        'krzysztof dlugosz': {
          desklyName: 'Krzysztof Długosz',
          slackUserId: 'U999',
          slackNames: ['Krzysztof Długosz'],
          linkedAt: '2026-11-01T09:00:00.000Z',
        },
      },
    });

    const { responses } = await runFind({
      text: '@Krzysztof Długosz',
      client: mockSlackClient({ listError: new Error('missing_scope') }),
      userMap,
    });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /Reservations for <@U999>/);
  });

  it('falls back to availability when the search endpoint fails', async () => {
    mockBackend({ searchStatus: 500 });

    const { responses, errors } = await runFind({ text: '@Krzysztof Długosz' });

    assert.match(responses[0].text, /Reservations for Krzysztof Długosz/);
    assert.match(responses[0].text, /Office: Zielona Góra, Floor 2/);
    assert.ok(errors.some((entry) => String(entry[0]).includes('Reservation search failed')));
  });

  it('finds a reservation on an explicit date', async () => {
    mockBackend({
      availabilityByDate: {
        '2026-11-25': { desks: [{ id: 'desk-1', status: 'reserved', reservedBy: 'Krzysztof Długosz' }] },
      },
    });

    const { responses } = await runFind({ text: '@Krzysztof Długosz 2026-11-25' });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /Reservations for Krzysztof Długosz – 2026-11-25/);
    assert.match(responses[0].text, /User: Krzysztof Długosz/);
  });

  it('reports no reservation on an explicit date without suggesting the next office day', async () => {
    mockBackend();

    const { responses } = await runFind({ text: '@Jan Kowalski next tuesday' });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /has no desk reservation on \d{4}-\d{2}-\d{2}, or is not present at the office\./);
    assert.ok(!responses[0].text.includes('Next office day'));
  });

  it('rejects an impossible date', async () => {
    mockBackend();

    const { responses } = await runFind({ text: '@Jan Kowalski 2026-02-30' });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /couldn't understand that date/);
  });

  it('asks for a name when the command text is empty', async () => {
    const { responses } = await runFind({ text: '' });

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /Please enter a first and last name/);
  });
});
