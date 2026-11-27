import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { normalizeName, slackNameCandidates } from './desks.js';

// ---------------------------------------------------------------------------
// Persistent Slack <-> Deskly connection map.
//
// The link is the NAME (normalized), not the email - this way it works even
// when a user does not reveal their email in Slack.
//
// The file (default .slack-user-map.json) is at the same time:
//   * written automatically on every successful match (by the sync),
//   * read when matching - saved connections take PRIORITY over the current
//     Slack name scan,
//   * manually editable - you can fix/override an assignment.
//
// Format:
// {
//   "version": 1,
//   "updatedAt": "2026-11-17T09:00:00.000Z",
//   "connections": {
//     "jan kowalski": {
//       "desklyName": "Jan Kowalski",
//       "slackUserId": "U0ABC123",
//       "slackNames": ["Jan Kowalski", "jan.kowalski"],
//       "linkedAt": "2026-11-17T09:00:00.000Z"
//     }
//   }
// }
// ---------------------------------------------------------------------------

const DEFAULT_USER_MAP_PATH = '.slack-user-map.json';
const USER_MAP_VERSION = 1;

const emptyUserMap = () => ({ version: USER_MAP_VERSION, updatedAt: null, connections: {} });

// Extracts the "connections" section and guards against a broken/incomplete file.
const readConnections = (value) =>
  value && typeof value === 'object' && value.connections && typeof value.connections === 'object'
    ? value.connections
    : {};

// Coerces any object into the known map shape.
const normalizeMap = (value) => ({
  version: USER_MAP_VERSION,
  updatedAt: value?.updatedAt ?? null,
  connections: { ...readConnections(value) },
});

// JSON file store. The path can be overridden with SLACK_USER_MAP_PATH.
export const createFileUserMap = (filePath = process.env.SLACK_USER_MAP_PATH || DEFAULT_USER_MAP_PATH) => ({
  read: () => {
    try {
      return normalizeMap(JSON.parse(readFileSync(filePath, 'utf8')));
    } catch {
      return emptyUserMap();
    }
  },
  write: (userMap) => {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${JSON.stringify(normalizeMap(userMap), null, 2)}\n`);
  },
});

// In-memory store - used in tests and as a safe fallback.
export const createMemoryUserMap = (initial = emptyUserMap()) => {
  let state = normalizeMap(initial);

  return {
    read: () => normalizeMap(state),
    write: (next) => {
      state = normalizeMap(next);
    },
    snapshot: () => normalizeMap(state),
  };
};

// Index: normalized name -> Slack user ID.
// We consider the entry key, the Deskly name and all Slack aliases so a match
// still works despite minor spelling differences.
export const buildUserMapIndex = (userMap) => {
  const index = new Map();

  for (const [key, connection] of Object.entries(readConnections(userMap))) {
    if (!connection?.slackUserId) {
      continue;
    }

    const names = [key, connection.desklyName, ...(connection.slackNames || [])];

    for (const name of names) {
      const normalized = normalizeName(name);

      if (normalized && !index.has(normalized)) {
        index.set(normalized, connection.slackUserId);
      }
    }
  }

  return index;
};

// Appends new matches, keeping manual entries and the first link date.
// Returns a new map object (does not mutate the input).
export const recordConnections = ({ userMap, matches = [], slackUsers = [], now = () => new Date().toISOString() }) => {
  const connections = { ...readConnections(userMap) };
  const namesById = new Map();

  for (const user of slackUsers) {
    if (user?.id) {
      namesById.set(user.id, slackNameCandidates(user));
    }
  }

  let changed = false;

  for (const match of matches) {
    const key = normalizeName(match?.name);
    const slackUserId = match?.slackUserId;

    if (!key || !slackUserId) {
      continue;
    }

    const existing = connections[key];
    const slackNames = namesById.get(slackUserId) || existing?.slackNames || [];

    // Same connection - we may just add new name aliases.
    if (existing?.slackUserId === slackUserId) {
      const merged = [...new Set([...(existing.slackNames || []), ...slackNames])];

      if (merged.length !== (existing.slackNames || []).length) {
        connections[key] = { ...existing, slackNames: merged };
        changed = true;
      }

      continue;
    }

    // New (or re-pointed) connection for this name.
    connections[key] = {
      desklyName: match.name,
      slackUserId,
      slackNames: [...new Set(slackNames)],
      linkedAt: existing?.linkedAt || now(),
    };
    changed = true;
  }

  if (!changed) {
    return normalizeMap(userMap);
  }

  return { version: USER_MAP_VERSION, updatedAt: now(), connections };
};
