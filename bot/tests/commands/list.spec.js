import assert from 'node:assert';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { listGetApi } from '../../listeners/commands/list.js';

const availability = {
  desks: [
    { id: 'desk-1', status: 'reserved', reservedBy: 'Krzysztof Długosz' },
    { id: 'desk-2', status: 'reserved', reservedBy: 'Anna Nowak' },
    { id: 'desk-3', status: 'available' },
  ],
};

const maps = {
  wroclaw: { desks: [{ id: 'desk-2', floor: 'Floor 1', office: 'wroclaw' }] },
  zielona_gora: {
    desks: [
      { id: 'desk-1', floor: '2', office: 'zielona_gora' },
      { id: 'desk-3', floor: '2', office: 'zielona_gora' },
    ],
  },
};

const mockBackend = () => {
  mock.method(globalThis, 'fetch', async (url) => {
    const value = String(url);

    if (value.includes('/desks/map')) {
      const office = new URL(value).searchParams.get('office');

      return { ok: true, json: async () => maps[office] || { desks: [] } };
    }

    return { ok: true, json: async () => availability };
  });
};

const runList = async (text) => {
  const responses = [];
  await listGetApi({
    ack: async () => {},
    command: { text },
    respond: async (payload) => responses.push(payload),
    logger: { error: () => {} },
  });

  return responses;
};

describe('list command', () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_BACKEND_URL = 'http://backend.test';
  });

  afterEach(() => {
    mock.restoreAll();
    delete process.env.NEXT_PUBLIC_BACKEND_URL;
  });

  it('lists only the requested office in the date, city, users format', async () => {
    mockBackend();

    const responses = await runList('Wrocław');

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /^\d{4}-\d{2}-\d{2} , Wrocław\n\nFloor 1\nAnna Nowak$/);
  });

  it('accepts the office key without Polish characters', async () => {
    mockBackend();

    const responses = await runList('zielona_gora');

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /, Zielona Góra\n\nFloor 2\nKrzysztof Długosz$/);
  });

  it('asks for an office when the city is missing or unknown', async () => {
    mockBackend();

    const missing = await runList('');
    const unknown = await runList('Poznań');

    assert.match(missing[0].text, /Pick an office/);
    assert.match(unknown[0].text, /Pick an office/);
  });

  it('includes permanent assignments', async () => {
    mock.method(globalThis, 'fetch', async (url) => {
      if (String(url).includes('/desks/map')) {
        return {
          ok: true,
          json: async () => ({
            desks: [
              { id: 'desk-2', floor: 'Floor 1', office: 'wroclaw' },
              { id: 'desk-4', floor: 'Floor 1', office: 'wroclaw' },
            ],
          }),
        };
      }

      return {
        ok: true,
        json: async () => ({
          desks: [
            { id: 'desk-2', status: 'reserved', reservedBy: 'Anna Nowak' },
            { id: 'desk-4', status: 'available', reservedBy: 'Piotr Zieliński', isPermanentAssignment: true },
          ],
        }),
      };
    });

    const responses = await runList('Wrocław');

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /, Wrocław\n\nFloor 1\nAnna Nowak, Piotr Zieliński$/);
  });

  it('groups users by floor and merges floor label variants', async () => {
    mock.method(globalThis, 'fetch', async (url) => {
      if (String(url).includes('/desks/map')) {
        return {
          ok: true,
          json: async () => ({
            desks: [
              { id: 'desk-a', floor: 'Floor 1', office: 'wroclaw' },
              { id: 'desk-b', floor: '1', office: 'wroclaw' },
              { id: 'desk-c', floor: '2', office: 'wroclaw' },
              { id: 'desk-d', floor: 'Groundfloor', office: 'wroclaw' },
            ],
          }),
        };
      }

      return {
        ok: true,
        json: async () => ({
          desks: [
            { id: 'desk-a', status: 'reserved', reservedBy: 'Piotr Zieliński' },
            { id: 'desk-b', status: 'reserved', reservedBy: 'Anna Nowak' },
            { id: 'desk-c', status: 'reserved', reservedBy: 'Krzysztof Długosz' },
            { id: 'desk-d', status: 'reserved', reservedBy: 'Oliwer Pawelski' },
          ],
        }),
      };
    });

    const responses = await runList('Wrocław');

    assert.strictEqual(responses.length, 1);
    assert.match(
      responses[0].text,
      /, Wrocław\n\nFloor 1\nAnna Nowak, Piotr Zieliński\n\nFloor 2\nKrzysztof Długosz\n\nGroundfloor\nOliwer Pawelski$/,
    );
  });

  it('prints an empty users list when the office has no reservations', async () => {
    mock.method(globalThis, 'fetch', async (url) => {
      if (String(url).includes('/desks/map')) {
        return { ok: true, json: async () => ({ desks: [{ id: 'desk-9', office: 'wroclaw' }] }) };
      }

      return { ok: true, json: async () => ({ desks: [] }) };
    });

    const responses = await runList('Wrocław');

    assert.strictEqual(responses.length, 1);
    assert.match(responses[0].text, /, Wrocław\n$/);
  });
});
