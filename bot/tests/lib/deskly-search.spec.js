import assert from 'node:assert';
import { afterEach, describe, it, mock } from 'node:test';
import { findUserReservations } from '../../lib/deskly-search.js';

const date = '2026-11-26';

const weekday = (value) => new Date(`${value}T00:00:00.000Z`).getUTCDay();

const respondOnce = (payload) => {
  const calls = [];

  mock.method(globalThis, 'fetch', async (url) => {
    calls.push(String(url));

    return { ok: true, json: async () => payload };
  });

  return calls;
};

describe('deskly search', () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it('uses one request with the original name and returns office details', async () => {
    const calls = respondOnce({
      reservations: [{ desk_id: 'd1', date, office: 'zielona_gora', floor: '2', user_name: 'Krzysztof Długosz' }],
      recurringReservations: [],
    });

    const result = await findUserReservations({
      apiUrl: 'http://backend.test',
      headers: {},
      names: ['Krzysztof Długosz'],
      date,
      lookaheadDays: 0,
    });

    const url = new URL(calls[0]);

    assert.strictEqual(calls.length, 1);
    assert.strictEqual(url.searchParams.get('query'), 'Krzysztof Długosz');
    assert.strictEqual(url.searchParams.get('startDate'), date);
    assert.strictEqual(url.searchParams.get('endDate'), date);
    assert.deepStrictEqual(result.desks, [
      {
        id: 'd1',
        reservedBy: 'Krzysztof Długosz',
        office: 'zielona_gora',
        floor: '2',
        date,
      },
    ]);
    assert.strictEqual(result.nextOfficeDay, null);
  });

  it('falls back to the first token when a separator breaks the full-name query', async () => {
    const queries = [];

    mock.method(globalThis, 'fetch', async (url) => {
      const query = new URL(String(url)).searchParams.get('query');
      queries.push(query);

      return {
        ok: true,
        json: async () =>
          query === 'krzysztof'
            ? {
                reservations: [{ desk_id: 'd2', date, office: 'wroclaw', floor: '1', user_name: 'Krzysztof Długosz' }],
                recurringReservations: [],
              }
            : { reservations: [], recurringReservations: [] },
      };
    });

    const result = await findUserReservations({
      apiUrl: 'http://backend.test',
      headers: {},
      names: ['krzysztof.dlugosz'],
      date,
      lookaheadDays: 0,
    });

    assert.deepStrictEqual(queries, ['krzysztof.dlugosz', 'krzysztof']);
    assert.strictEqual(result.desks.length, 1);
  });

  it('expands recurring reservations on office days without a type', async () => {
    respondOnce({
      reservations: [],
      recurringReservations: [
        {
          desk_id: 'd3',
          office: 'zielona_gora',
          floor: '3',
          user_name: 'Jan Kowalski',
          daysOfWeek: [weekday(date)],
        },
      ],
    });

    const result = await findUserReservations({
      apiUrl: 'http://backend.test',
      headers: {},
      names: ['Jan Kowalski'],
      date,
      lookaheadDays: 7,
    });

    assert.strictEqual(result.desks.length, 1);
    assert.strictEqual(result.desks[0].date, date);
    assert.ok(!('isPermanentAssignment' in result.desks[0]));
  });

  it('returns the next office day from the same response', async () => {
    const future = '2026-11-27';

    respondOnce({
      reservations: [{ desk_id: 'd4', date: future, office: 'wroclaw', floor: '1', user_name: 'Jan Kowalski' }],
      recurringReservations: [],
    });

    const result = await findUserReservations({
      apiUrl: 'http://backend.test',
      headers: {},
      names: ['Jan Kowalski'],
      date,
      lookaheadDays: 7,
    });

    assert.strictEqual(result.desks.length, 0);
    assert.deepStrictEqual(result.nextOfficeDay, { date: future, office: 'wroclaw', floor: '1' });
  });

  it('throws on a failed search response', async () => {
    mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 500 }));

    await assert.rejects(
      () =>
        findUserReservations({
          apiUrl: 'http://backend.test',
          headers: {},
          names: ['Jan Kowalski'],
          date,
          lookaheadDays: 0,
        }),
      /Search API error: 500/,
    );
  });
});
