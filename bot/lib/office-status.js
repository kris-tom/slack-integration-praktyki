import { normalizeEmail, normalizeName, officeNames, slackNameCandidates } from './desks.js';

// Emoji and texts used to set Slack statuses.
export const STATUS_EMOJI = ':office:';
export const WFH_EMOJI = ':house_with_garden:';
export const WFH_TEXT = 'Working from home';

// Accounts we never touch (Slackbot has no regular profile).
const IGNORED_SLACK_USER_IDS = new Set(['USLACKBOT']);

// An office day is Monday-Friday.
export const isOfficeDay = (isoDate) => {
  const day = new Date(`${isoDate}T00:00:00.000Z`).getUTCDay();

  return day !== 0 && day !== 6;
};

// A Slack profile "has a status" when either the text or the emoji is set.
// Used to avoid overwriting statuses people set themselves.
export const hasSlackStatus = (profile) =>
  Boolean((profile?.status_text || '').trim() || (profile?.status_emoji || '').trim());

// Numeric floors become "piętro N"; descriptive ones ("Floor 2") stay as-is.
export const formatFloor = (floor) => {
  const value = String(floor ?? '').trim();

  if (!value) {
    return '';
  }

  return /^\d+$/.test(value) ? `piętro ${value}` : value;
};

// Status text, e.g. "Wrocław · piętro 1".
export const buildStatusText = ({ office, floor }) => {
  const officeName = officeNames[office] || office || '';

  return [officeName, formatFloor(floor)].filter(Boolean).join(' · ');
};

// Builds the list of people who need an office status.
// Key = normalized Deskly name (reservedBy), value = { name, text }.
// Includes reservations and permanent assignments (the latter only on office days).
export const collectStatusTargets = ({ desks = [], deskDetails = new Map(), officeDay = true }) => {
  const targets = new Map();

  for (const desk of desks) {
    const reserved = desk?.status === 'reserved';
    const permanent = officeDay && desk?.isPermanentAssignment === true;

    if ((!reserved && !permanent) || !desk.reservedBy) {
      continue;
    }

    const details = deskDetails.get(String(desk.id)) || {};
    const text = buildStatusText({ office: details.office, floor: details.floor });
    const key = normalizeName(desk.reservedBy);

    if (!text || !key || targets.has(key)) {
      continue;
    }

    targets.set(key, { name: desk.reservedBy, text });
  }

  return targets;
};

// Collects names that point to MORE THAN ONE Slack user.
// Returns a map: normalized name -> [Slack user ID, ...].
// This guards against "two Jan Kowalskis": when a name is ambiguous we do not
// guess - we leave it for manual resolution.
export const collectAmbiguousSlackNames = (slackUsers = []) => {
  const idsByKey = new Map();

  for (const user of slackUsers) {
    if (!user?.id || user.deleted || user.is_bot) {
      continue;
    }

    for (const candidate of slackNameCandidates(user)) {
      const key = normalizeName(candidate);

      if (!key) {
        continue;
      }

      const ids = idsByKey.get(key) || new Set();
      ids.add(user.id);
      idsByKey.set(key, ids);
    }
  }

  const ambiguous = new Map();

  for (const [key, ids] of idsByKey) {
    if (ids.size > 1) {
      ambiguous.set(key, [...ids]);
    }
  }

  return ambiguous;
};

// Slack user index: normalized name -> Slack user ID.
// Bots and deleted accounts are skipped. Ambiguous names (2+ users) are
// DELIBERATELY skipped - otherwise one of them would get a status "by accident".
export const buildSlackUserIndex = (slackUsers = []) => {
  const index = new Map();
  const ambiguous = collectAmbiguousSlackNames(slackUsers);

  for (const user of slackUsers) {
    if (!user || user.deleted || user.is_bot) {
      continue;
    }

    for (const candidate of slackNameCandidates(user)) {
      const key = normalizeName(candidate);

      if (key && !ambiguous.has(key) && !index.has(key)) {
        index.set(key, user.id);
      }
    }
  }

  return index;
};

// Matches targets (Deskly) to Slack users by normalized name.
export const matchTargetsToSlackUsers = ({ targets, userIndex }) => {
  const matches = [];

  for (const [key, target] of targets) {
    const slackUserId = userIndex.get(key);

    if (slackUserId) {
      matches.push({ slackUserId, name: target.name, text: target.text });
    }
  }

  return matches;
};

// Slack email index: email -> [Slack user ID, ...].
// The email comes from the profile; it works when the app has the
// `users:read.email` scope.
export const buildSlackEmailIndex = (slackUsers = []) => {
  const index = new Map();

  for (const user of slackUsers) {
    if (!user?.id || user.deleted || user.is_bot) {
      continue;
    }

    const email = normalizeEmail(user.profile?.email);

    if (!email) {
      continue;
    }

    index.set(email, [...(index.get(email) || []), user.id]);
  }

  return index;
};

// DUPLICATE RESOLUTION BY EMAIL.
// For each ambiguous name we take the Deskly emails for that name and then look
// for a Slack user with the same email.
// We resolve ONLY when the signal is unambiguous:
//   * Deskly has exactly 1 person with that name, and
//   * exactly 1 Slack user has that email.
// Otherwise the name stays ambiguous and is reported.
// This way the email is only a "tie-breaker", not the primary key.
export const resolveAmbiguousByEmail = ({ ambiguous = [], desklyUsers = [], slackUsers = [] }) => {
  const slackEmailIndex = buildSlackEmailIndex(slackUsers);
  const emailsByName = new Map();

  for (const user of desklyUsers) {
    const key = normalizeName(user?.name);
    const email = normalizeEmail(user?.email);

    if (!key || !email) {
      continue;
    }

    emailsByName.set(key, new Set([...(emailsByName.get(key) || []), email]));
  }

  const resolved = [];
  const unresolved = [];

  for (const entry of ambiguous) {
    const emails = emailsByName.get(normalizeName(entry.name)) || new Set();

    if (emails.size !== 1) {
      unresolved.push({ ...entry, reason: emails.size === 0 ? 'no-deskly-email' : 'multiple-deskly-users' });
      continue;
    }

    const [email] = [...emails];
    const slackUserIds = slackEmailIndex.get(email) || [];

    if (slackUserIds.length === 1) {
      resolved.push({ slackUserId: slackUserIds[0], name: entry.name, email, slackUserIds: entry.slackUserIds });
      continue;
    }

    unresolved.push({
      ...entry,
      reason: slackUserIds.length === 0 ? 'no-email-match' : 'multiple-email-matches',
    });
  }

  return { resolved, unresolved };
};

// All "managed" Slack users - they get the working-from-home status when they
// have no reservation. Bots, deleted accounts and Slackbot are skipped.
export const collectManagedSlackUserIds = (slackUsers = []) => {
  const ids = new Set();

  for (const user of slackUsers) {
    if (!user?.id || user.deleted || user.is_bot || IGNORED_SLACK_USER_IDS.has(user.id)) {
      continue;
    }

    ids.add(user.id);
  }

  return ids;
};
