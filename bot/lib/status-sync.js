import { buildHeaders, fetchWithTimeout, normalizeName, officeNames } from './desks.js';
import {
  buildSlackUserIndex,
  collectAmbiguousSlackNames,
  collectManagedSlackUserIds,
  collectStatusTargets,
  hasSlackStatus,
  isOfficeDay,
  matchTargetsToSlackUsers,
  resolveAmbiguousByEmail,
  STATUS_EMOJI,
  WFH_EMOJI,
  WFH_TEXT,
} from './office-status.js';
import { zonedDateString } from './schedule.js';
import { buildUserMapIndex, recordConnections } from './user-map.js';

export const isStatusSyncEnabled = (env = process.env) =>
  String(env.STATUS_SYNC_ENABLED ?? 'true').toLowerCase() !== 'false';

// Slack allows ~30 profile updates per minute - we respect that limit.
const DEFAULT_MAX_PROFILES_PER_MINUTE = 30;
const RATE_LIMIT_WINDOW_MS = 60000;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Token errors after which it is worth refreshing the token and retrying.
const isTokenError = (error) => ['token_expired', 'invalid_auth', 'not_authed'].includes(error?.data?.error);

// Fetches office/floor details from all offices and returns a map: desk id -> details.
const fetchDeskDetails = async ({ apiUrl, headers, date }) => {
  const deskDetails = new Map();

  await Promise.all(
    Object.keys(officeNames).map(async (office) => {
      const response = await fetchWithTimeout(`${apiUrl}/desks/map?office=${office}&date=${date}`, { headers });

      if (!response.ok) {
        return;
      }

      const data = await response.json();

      for (const desk of data.desks || []) {
        deskDetails.set(String(desk.id), desk);
      }
    }),
  );

  return deskDetails;
};

// Fetches all Slack users (with pagination).
const fetchSlackUsers = async (slackClient) => {
  const users = [];
  let cursor = '';

  do {
    const response = await slackClient.users.list({ limit: 200, ...(cursor ? { cursor } : {}) });
    users.push(...(response.members || []));
    cursor = response.response_metadata?.next_cursor || '';
  } while (cursor);

  return users;
};

// Sets a profile for one user; on a token error it refreshes the token and retries.
const setProfile = async ({ slackClient, resolveToken, refreshToken, operation }) => {
  const token = await resolveToken();

  try {
    await slackClient.users.profile.set({ token, user: operation.slackUserId, profile: operation.profile });
  } catch (error) {
    if (!refreshToken || !isTokenError(error)) {
      throw error;
    }

    const freshToken = await refreshToken();
    await slackClient.users.profile.set({ token: freshToken, user: operation.slackUserId, profile: operation.profile });
  }
};

// Runs the operations respecting the per-minute limit and collects stats.
const runOperations = async ({ operations, slackClient, resolveToken, refreshToken, logger, sleep, maxPerMinute }) => {
  const result = { updated: 0, cleared: 0, failed: 0, applied: [] };
  let windowStart = Date.now();
  let windowCount = 0;

  for (const operation of operations) {
    if (windowCount >= maxPerMinute) {
      const elapsed = Date.now() - windowStart;

      if (elapsed < RATE_LIMIT_WINDOW_MS) {
        await sleep(RATE_LIMIT_WINDOW_MS - elapsed);
      }

      windowStart = Date.now();
      windowCount = 0;
    }

    try {
      await setProfile({ slackClient, resolveToken, refreshToken, operation });

      windowCount += 1;
      result.applied.push(operation);

      if (operation.type === 'set') {
        result.updated += 1;
      } else {
        result.cleared += 1;
      }
    } catch (error) {
      result.failed += 1;
      logger?.error(':no_entry_sign: Failed to update a Slack status:', error);
    }
  }

  return result;
};

// Deskly emails are needed only to resolve duplicate names.
// When the source is not configured (or the database does not respond) - empty
// list, and duplicates stay ambiguous and are reported.
const fetchDesklyUsers = async ({ desklyDirectory, logger }) => {
  if (!desklyDirectory?.fetchUsers) {
    return [];
  }

  try {
    return await desklyDirectory.fetchUsers();
  } catch (error) {
    logger?.error(':no_entry_sign: Could not read Deskly user emails:', error);

    return [];
  }
};

// Main sync flow:
//   1. fetches reservations and office details from Deskly,
//   2. turns them into a list of people + the target status text,
//   3. matches people to Slack users by name (using the persistent map), and
//      resolves ambiguous names (2+ Slack users) by email,
//   4. sets statuses only where something changed and the user has no status of
//      their own (personal statuses are never overwritten),
//   5. clears its own statuses that lost their basis (e.g. a reservation disappeared).
export const syncOfficeStatuses = async ({
  enabled = isStatusSyncEnabled(),
  slackClient,
  profileToken,
  getProfileToken,
  refreshProfileToken,
  logger,
  apiUrl,
  headers = buildHeaders(),
  store,
  userMap,
  desklyDirectory,
  date,
  force = false,
  sleep = defaultSleep,
  maxPerMinute = DEFAULT_MAX_PROFILES_PER_MINUTE,
}) => {
  if (!enabled) {
    return {
      date: date || zonedDateString(),
      forced: force,
      updated: 0,
      cleared: 0,
      failed: 0,
      matched: 0,
      total: 0,
      workingFromHome: 0,
      ambiguous: [],
      emailResolved: 0,
      unmatched: [],
      disabled: true,
    };
  }

  const resolveToken = getProfileToken || (async () => profileToken);

  if (!apiUrl) {
    throw new Error('Missing NEXT_PUBLIC_BACKEND_URL');
  }

  if (!getProfileToken && !profileToken) {
    throw new Error('Missing SLACK_USER_TOKEN (an admin user token with users.profile:write)');
  }

  const syncDate = date || zonedDateString();
  const availabilityResponse = await fetchWithTimeout(`${apiUrl}/desks/availability?date=${syncDate}`, { headers });

  if (!availabilityResponse.ok) {
    throw new Error(`Availability API error: ${availabilityResponse.status}`);
  }

  const availability = await availabilityResponse.json();
  const deskDetails = await fetchDeskDetails({ apiUrl, headers, date: syncDate });
  const targets = collectStatusTargets({
    desks: availability.desks || [],
    deskDetails,
    officeDay: isOfficeDay(syncDate),
  });

  const slackUsers = await fetchSlackUsers(slackClient);

  // Current Slack profile per user - needed to avoid overwriting statuses that
  // people set themselves.
  const profileByUserId = new Map();

  for (const user of slackUsers) {
    if (user?.id) {
      profileByUserId.set(user.id, user.profile || {});
    }
  }

  // Previously saved connections (the map file) take PRIORITY over the current
  // Slack name scan - this allows manual fixes.
  const storedUserMap = userMap?.read?.() || null;
  const userIndex = buildSlackUserIndex(slackUsers);

  if (storedUserMap) {
    for (const [name, slackUserId] of buildUserMapIndex(storedUserMap)) {
      userIndex.set(name, slackUserId);
    }
  }

  const matches = matchTargetsToSlackUsers({ targets, userIndex });

  // SAFEGUARD: names that belong to 2+ people in Slack are skipped by
  // buildSlackUserIndex. We do not guess "the first one on the list" - we first
  // try to resolve by email, and if that fails we report and leave profiles alone.
  const ambiguousNames = collectAmbiguousSlackNames(slackUsers);
  const ambiguousCandidates = [];

  for (const [key, target] of targets) {
    if (userIndex.has(key) || !ambiguousNames.has(key)) {
      continue;
    }

    ambiguousCandidates.push({ name: target.name, slackUserIds: ambiguousNames.get(key) });
  }

  // Email resolution: Deskly (unique email) <-> Slack (profile.email).
  const desklyUsers = await fetchDesklyUsers({ desklyDirectory, logger });
  const emailResolution = resolveAmbiguousByEmail({
    ambiguous: ambiguousCandidates,
    desklyUsers,
    slackUsers,
  });

  // Resolved duplicates are treated as regular matches. Only names we could NOT
  // resolve are skipped (no status at all, including WFH).
  const ambiguous = emailResolution.unresolved;
  const skippedSlackUserIds = new Set(ambiguous.flatMap((entry) => entry.slackUserIds));

  for (const match of emailResolution.resolved) {
    matches.push({
      slackUserId: match.slackUserId,
      name: match.name,
      text: targets.get(normalizeName(match.name))?.text || '',
    });
  }

  // We persist the recognized name -> Slack user ID pairs so later syncs
  // (and the /find command) use ready-made connections.
  if (userMap && storedUserMap) {
    userMap.write(recordConnections({ userMap: storedUserMap, matches, slackUsers }));
  }

  const desired = new Map(matches.map((match) => [match.slackUserId, { text: match.text, emoji: STATUS_EMOJI }]));

  // Every managed user without a reservation gets the working-from-home status.
  // We skip people with an ambiguous name - we do not touch their profile at all.
  for (const slackUserId of collectManagedSlackUserIds(slackUsers)) {
    if (!desired.has(slackUserId) && !skippedSlackUserIds.has(slackUserId)) {
      desired.set(slackUserId, { text: WFH_TEXT, emoji: WFH_EMOJI });
    }
  }

  const workingFromHome = [...desired.values()].filter((status) => status.text === WFH_TEXT).length;
  const previous = store.read();
  const next = {};
  const operations = [];

  // A status is "ours" when the user currently has exactly the text the bot set
  // on a previous run. Anything else is a personal status.
  const isOwnedByBot = (slackUserId, currentText) => {
    const botText = (previous[slackUserId] || '').trim();

    return botText !== '' && currentText === botText;
  };

  // We only write a status when the user has none, or when the current one is
  // the bot's own. Personal statuses ("In a meeting", "Vacation") are never
  // overwritten.
  for (const [slackUserId, status] of desired) {
    const profile = profileByUserId.get(slackUserId) || {};
    const currentText = (profile.status_text || '').trim();

    if (hasSlackStatus(profile) && !isOwnedByBot(slackUserId, currentText)) {
      continue;
    }

    if (force || currentText !== status.text) {
      operations.push({
        type: 'set',
        slackUserId,
        profile: { status_text: status.text, status_emoji: status.emoji },
      });
    } else {
      // Already correct - keep it in the state without touching Slack.
      next[slackUserId] = status.text;
    }
  }

  // We clear statuses the bot set before that no longer have a basis.
  // We never clear a status the user changed themselves, and we leave ambiguous
  // people alone.
  for (const slackUserId of Object.keys(previous)) {
    if (desired.has(slackUserId) || skippedSlackUserIds.has(slackUserId)) {
      continue;
    }

    const profile = profileByUserId.get(slackUserId);

    // When we can see the profile, only clear our own status. If the user is no
    // longer in the workspace we cannot check, so we clear the leftover.
    if (profile && !isOwnedByBot(slackUserId, (profile.status_text || '').trim())) {
      continue;
    }

    operations.push({
      type: 'clear',
      slackUserId,
      profile: { status_text: '', status_emoji: '' },
    });
  }

  const result = await runOperations({
    operations,
    slackClient,
    resolveToken,
    refreshToken: refreshProfileToken,
    logger,
    sleep,
    maxPerMinute,
  });

  // After successful operations we update the local state.
  for (const operation of result.applied) {
    if (operation.type === 'set') {
      next[operation.slackUserId] = operation.profile.status_text;
    } else {
      delete next[operation.slackUserId];
    }
  }

  // If clearing failed, do not lose the information about the old status.
  const appliedClears = new Set(
    result.applied.filter((operation) => operation.type === 'clear').map((operation) => operation.slackUserId),
  );

  for (const operation of operations) {
    if (operation.type === 'clear' && !appliedClears.has(operation.slackUserId)) {
      next[operation.slackUserId] = previous[operation.slackUserId];
    }
  }

  // The state of skipped people (ambiguous names) is copied over unchanged so we
  // do not lose their status info on the next run.
  for (const slackUserId of skippedSlackUserIds) {
    if (previous[slackUserId] !== undefined) {
      next[slackUserId] = previous[slackUserId];
    }
  }

  store.write(next);

  const matchedKeys = new Set(matches.map((match) => normalizeName(match.name)));
  const ambiguousKeys = new Set(ambiguous.map((entry) => normalizeName(entry.name)));

  // We return a summary - including unmatched people and ambiguous names.
  return {
    date: syncDate,
    forced: force,
    updated: result.updated,
    cleared: result.cleared,
    failed: result.failed,
    matched: matches.length,
    total: targets.size,
    workingFromHome,
    ambiguous,
    emailResolved: emailResolution.resolved.length,
    unmatched: [...targets.keys()].filter((key) => !matchedKeys.has(key) && !ambiguousKeys.has(key)),
  };
};
