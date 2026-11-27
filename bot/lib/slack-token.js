import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// The user token (users.profile:write) is needed to set statuses.
// We keep it in a file and refresh it when Slack token rotation is enabled.
const DEFAULT_TOKEN_PATH = '.office-status-tokens.json';
const DEFAULT_ENV_PATH = '.env';
const EXPIRY_MARGIN_MS = 60 * 1000;

const readJson = (filePath) => {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
};

const clean = (value) => (value && value !== 'undefined' ? value : '');

// Computes the token expiry from expires_in or exp.
const computeExpiry = (data, now) => {
  const expiresIn = Number(data.expires_in) || 0;

  if (expiresIn) {
    return now() + expiresIn * 1000;
  }

  const exp = Number(data.exp) || 0;

  if (!exp) {
    return 0;
  }

  return exp < 1e12 ? exp * 1000 : exp;
};

// Updates values in the .env file (e.g. after token rotation) without touching the rest.
const upsertEnv = (filePath, entries) => {
  try {
    const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
    const keys = Object.keys(entries).filter((key) => clean(entries[key]));
    const next = lines.map((line) => {
      const key = keys.find((candidate) => line.startsWith(`${candidate}=`));

      return key ? `${key}=${entries[key]}` : line;
    });

    for (const key of keys) {
      if (!lines.some((line) => line.startsWith(`${key}=`))) {
        next.push(`${key}=${entries[key]}`);
      }
    }

    writeFileSync(filePath, `${next.join('\n').replace(/\n+$/, '')}\n`);
  } catch {
    return;
  }
};

// Token manager: keeps the access token in memory/file and can refresh it.
export const createSlackTokenManager = ({
  accessToken = '',
  refreshToken = '',
  tokenPath = process.env.STATUS_TOKEN_PATH || DEFAULT_TOKEN_PATH,
  envPath = DEFAULT_ENV_PATH,
  apiUrl = 'https://slack.com/api',
  fetchImpl = fetch,
  now = () => Date.now(),
} = {}) => {
  const stored = readJson(tokenPath) || {};
  let state = {
    accessToken: clean(stored.accessToken) || clean(accessToken),
    refreshToken: clean(stored.refreshToken) || clean(refreshToken),
    expiresAt: stored.expiresAt || 0,
  };

  const persist = () => {
    try {
      mkdirSync(dirname(tokenPath), { recursive: true });
      writeFileSync(tokenPath, `${JSON.stringify(state, null, 2)}\n`);
    } catch {
      return;
    }
  };

  // Rotation: exchanges the refresh token for a new access token and stores it.
  const rotate = async () => {
    if (!state.refreshToken) {
      throw new Error('Missing SLACK_USER_REFRESH_TOKEN (Slack token rotation is enabled)');
    }

    const response = await fetchImpl(`${apiUrl}/tooling.tokens.rotate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ refresh_token: state.refreshToken }).toString(),
    });
    const data = await response.json();

    if (!data.ok) {
      throw new Error(`Slack token rotation failed: ${data.error}`);
    }

    const accessToken = data.access_token || data.token;

    if (!accessToken) {
      throw new Error('Slack token rotation returned no access token');
    }

    state = {
      accessToken,
      refreshToken: data.refresh_token,
      expiresAt: computeExpiry(data, now),
    };
    persist();
    upsertEnv(envPath, { SLACK_USER_TOKEN: state.accessToken, SLACK_USER_REFRESH_TOKEN: state.refreshToken });

    return state.accessToken;
  };

  // Returns the current token; if it expires soon, refreshes it first.
  const getAccessToken = async () => {
    if (state.refreshToken && state.expiresAt && state.expiresAt - now() <= EXPIRY_MARGIN_MS) {
      return rotate();
    }

    return state.accessToken;
  };

  return { getAccessToken, refresh: rotate };
};

let singleton;

export const getSlackTokenManager = () => {
  if (!singleton) {
    singleton = createSlackTokenManager({
      accessToken: process.env.SLACK_USER_TOKEN,
      refreshToken: process.env.SLACK_USER_REFRESH_TOKEN,
      apiUrl: process.env.SLACK_API_URL || 'https://slack.com/api',
    });
  }

  return singleton;
};

export const resetSlackTokenManager = () => {
  singleton = undefined;
};
