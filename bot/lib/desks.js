// Shared helpers for the commands and the status sync.
// This is where the Slack <-> Deskly bridge lives: name normalization.

export const officeNames = {
  zielona_gora: 'Zielona Góra',
  wroclaw: 'Wrocław',
};

export const REQUEST_TIMEOUT_MS = 8000;

// Normalizes a name into a comparable form.
// The heart of Slack <-> Deskly matching: both sides go through this function,
// so "Krzysztof Długosz", "krzysztof.dlugosz" and "KRZYSZTOF  DLUGOSZ" all map
// to the same key. It strips Polish characters (ł), diacritics, separators
// (., _, -) and repeated spaces.
export const normalizeName = (value = '') =>
  value
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

// Every known variant of a Slack user name. A user may have different fields
// filled in, so we try each of them.
export const slackNameCandidates = (user) =>
  [user?.real_name, user?.profile?.real_name, user?.profile?.display_name, user?.name].filter(Boolean);

// Normalizes an email for comparisons (Deskly <-> Slack). The email is the only
// tie-breaker for duplicate names - we use it ONLY then.
export const normalizeEmail = (value = '') =>
  String(value ?? '')
    .trim()
    .toLowerCase();

// Turns any text ("wroclaw", "Zielona Góra") into an office key.
export const resolveOffice = (input = '') => {
  const normalized = normalizeName(input);

  if (!normalized) {
    return '';
  }

  const match = Object.keys(officeNames).find(
    (key) => normalizeName(key) === normalized || normalizeName(officeNames[key]) === normalized,
  );

  return match || '';
};

// Headers for the Deskly backend. The token is optional (often missing locally/CI).
export const buildHeaders = () => {
  const token = process.env.BACKEND_API_TOKEN || process.env.OKTA_ACCESS_TOKEN;

  return token ? { Accept: 'application/json', Authorization: `Bearer ${token}` } : { Accept: 'application/json' };
};

// fetch with a hard timeout - a hung backend must not block the bot.
export const fetchWithTimeout = async (url, options = {}) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};
