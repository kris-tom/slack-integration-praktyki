import { fetchWithTimeout, normalizeName } from './desks.js';

// Deskly search returns reservations in a date range, so /find can avoid per-day availability scans.

const toIsoDate = (date) => date.toISOString().split('T')[0];

const shiftDate = (isoDate, days) => {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);

  return toIsoDate(date);
};

const isOfficeDay = (isoDate) => {
  const day = new Date(`${isoDate}T00:00:00.000Z`).getUTCDay();

  return day !== 0 && day !== 6;
};

export const matchesAnyName = (value, normalizedNames) => {
  const normalized = normalizeName(value || '');

  return normalized !== '' && normalizedNames.has(normalized);
};

// Search uses the original name first; the first token is a fallback for handle-like values.
const queryVariants = (names = []) => {
  const values = names.map((name) => String(name || '').trim()).filter(Boolean);
  const tokens = values.map((value) => value.split(/[\s._-]+/)[0]).filter(Boolean);

  return [...new Set([...values, ...tokens])].slice(0, 4);
};

const fetchSearchPage = async ({ apiUrl, headers, query, startDate, endDate }) => {
  const url = new URL(`${apiUrl}/search/reservations`);
  url.searchParams.set('query', query);
  url.searchParams.set('startDate', startDate);
  url.searchParams.set('endDate', endDate);

  const response = await fetchWithTimeout(url.toString(), { headers });

  if (!response.ok) {
    throw new Error(`Search API error: ${response.status}`);
  }

  return response.json();
};

const normalizedDate = (value, fallback) => String(value || fallback).slice(0, 10);

const toDesk = (row, date) => ({
  id: String(row.desk_id ?? row.id ?? ''),
  reservedBy: row.user_name || row.reservedBy || '',
  office: row.office || '',
  floor: row.floor || '',
  date: normalizedDate(row.date, date),
});

// Recurring rows describe weekdays; expand them into concrete office-day reservations.
const expandRecurringRows = ({ rows, startDate, endDate, normalizedNames }) => {
  const result = [];

  for (const row of rows || []) {
    if (!matchesAnyName(row.user_name, normalizedNames)) {
      continue;
    }

    const daysOfWeek = (row.daysOfWeek || []).map(Number);

    for (let date = startDate; date <= endDate; date = shiftDate(date, 1)) {
      if (!isOfficeDay(date)) {
        continue;
      }

      const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();

      if (!daysOfWeek.includes(weekday)) {
        continue;
      }

      result.push(toDesk(row, date));
    }
  }

  return result;
};

const collectRows = ({ payload, normalizedNames, startDate, endDate }) => {
  const oneTime = (payload.reservations || [])
    .filter((row) => matchesAnyName(row.user_name, normalizedNames))
    .map((row) => toDesk(row, row.date));
  const recurring = expandRecurringRows({
    rows: payload.recurringReservations,
    startDate,
    endDate,
    normalizedNames,
  });

  const unique = new Map();

  for (const desk of [...oneTime, ...recurring]) {
    unique.set(`${desk.date}|${desk.id}`, desk);
  }

  return [...unique.values()];
};

const groupByDate = (rows) => {
  const byDate = new Map();

  for (const desk of rows) {
    const existing = byDate.get(desk.date) || [];
    existing.push(desk);
    byDate.set(desk.date, existing);
  }

  return byDate;
};

// Returns reservations for the requested day, or the next office day with a booking.
const selectReservations = ({ byDate, date, lookaheadDays }) => {
  const desks = byDate.get(date) || [];

  if (desks.length > 0 || lookaheadDays <= 0) {
    return { desks, nextOfficeDay: null };
  }

  for (let offset = 1; offset <= lookaheadDays; offset += 1) {
    const candidate = shiftDate(date, offset);

    if (!isOfficeDay(candidate)) {
      continue;
    }

    const rows = byDate.get(candidate) || [];

    if (rows.length > 0) {
      return {
        desks: [],
        nextOfficeDay: { date: candidate, office: rows[0].office, floor: rows[0].floor },
      };
    }
  }

  return { desks: [], nextOfficeDay: null };
};

export const findUserReservations = async ({ apiUrl, headers, names = [], date, lookaheadDays = 14 }) => {
  const normalizedNames = new Set(names.map(normalizeName));
  const endDate = shiftDate(date, lookaheadDays);

  for (const query of queryVariants(names)) {
    const payload = await fetchSearchPage({ apiUrl, headers, query, startDate: date, endDate });
    const rows = collectRows({ payload, normalizedNames, startDate: date, endDate });

    if (rows.length > 0) {
      return selectReservations({ byDate: groupByDate(rows), date, lookaheadDays });
    }
  }

  return selectReservations({ byDate: new Map(), date, lookaheadDays });
};
