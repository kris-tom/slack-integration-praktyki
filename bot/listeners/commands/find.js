import { findUserReservations, matchesAnyName } from '../../lib/deskly-search.js';
import { buildHeaders, fetchWithTimeout, normalizeName, officeNames, slackNameCandidates } from '../../lib/desks.js';
import { parseFindDate } from '../../lib/find-date.js';
import { zonedDateString } from '../../lib/schedule.js';
import { createSlackDirectory } from '../../lib/slack-directory.js';
import { buildUserMapIndex, recordConnections } from '../../lib/user-map.js';

// Reuse one Slack directory cache per Bolt client instance.
const directoryByClient = new WeakMap();

const getDirectory = (client) => {
  if (!client || typeof client !== 'object') {
    return createSlackDirectory();
  }

  let directory = directoryByClient.get(client);

  if (!directory) {
    directory = createSlackDirectory({ client });
    directoryByClient.set(client, directory);
  }

  return directory;
};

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

const LOOKAHEAD_DAYS = 14;

const describeFloor = (floor) => {
  const value = String(floor ?? '')
    .trim()
    .replace(/^floor\s+/i, '');

  if (!value) {
    return 'Unknown';
  }

  const label = `${value[0].toUpperCase()}${value.slice(1)}`;

  return /^\d+$/.test(value) ? `Floor ${label}` : label;
};

// Human-readable description of the next office day, e.g. "Monday, 24 Nov (Wrocław, Floor 1)".
const describeNextOfficeDay = ({ date, office, floor }) => {
  const day = new Date(`${date}T00:00:00.000Z`).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
  const place = [officeNames[office] || office, floor].filter(Boolean).join(', ');

  return place ? `${day} (${place})` : day;
};

// Map: desk id -> details (office, floor) for a given day.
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

// Finds the nearest future reservation (skips weekends, looks 14 days ahead).
const findNextReservation = async ({ apiUrl, headers, normalizedNames, today }) => {
  for (let offset = 1; offset <= LOOKAHEAD_DAYS; offset += 1) {
    const date = shiftDate(today, offset);

    if (!isOfficeDay(date)) {
      continue;
    }

    const response = await fetchWithTimeout(`${apiUrl}/desks/availability?date=${date}`, { headers });

    if (!response.ok) {
      continue;
    }

    const data = await response.json();
    const match = (data.desks || []).find((desk) => matchesAnyName(desk.reservedBy, normalizedNames));

    if (!match) {
      continue;
    }

    const deskDetails = await fetchDeskDetails({ apiUrl, headers, date });
    const details = deskDetails.get(String(match.id)) || {};

    return { date, office: details.office, floor: details.floor };
  }

  return null;
};

const findUserReservationsLegacy = async ({ apiUrl, headers, names, date, explicit, logger }) => {
  const normalizedNames = new Set(names.map(normalizeName));
  const response = await fetchWithTimeout(`${apiUrl}/desks/availability?date=${date}`, {
    method: 'GET',
    headers,
  });

  if (!response.ok) {
    throw new Error(`API error: ${response.status}`);
  }

  const data = await response.json();
  const desks = (data.desks || [])
    .filter((desk) => matchesAnyName(desk.reservedBy, normalizedNames))
    .map((desk) => ({
      id: String(desk.id),
      reservedBy: desk.reservedBy,
      office: '',
      floor: '',
    }));

  if (desks.length > 0) {
    const details = await fetchDeskDetails({ apiUrl, headers, date });

    for (const desk of desks) {
      const info = details.get(desk.id) || {};
      desk.office = info.office || '';
      desk.floor = info.floor || '';
    }

    return { desks, nextOfficeDay: null };
  }

  const nextOfficeDay = explicit
    ? null
    : await findNextReservation({ apiUrl, headers, normalizedNames, today: date }).catch((error) => {
        logger.error(':no_entry_sign: Error fetching next reservation:', error);

        return null;
      });

  return { desks: [], nextOfficeDay };
};

// <@U123> or <@U123|label> from Slack.
const extractMention = (text = '') => text.match(/<@([A-Z0-9]+)(?:\|([^>]+))?>/);

const extractMentionId = (text = '') => extractMention(text)?.[1] || '';

// Extracts a name: from the mention label, or from the raw text (without @) if absent.
const extractName = (text = '') => {
  const mention = extractMention(text);

  if (mention) {
    return mention[2]?.trim() || '';
  }

  return text.trim().replace(/^@+/, '').trim();
};

// Just the handle, e.g. "@jankowalski" -> "jankowalski" (only when the whole text is a handle).
const extractHandle = (text = '') => text.trim().match(/^@([^\s@]+)$/)?.[1] || '';

// Returns all Slack users with the given name (to detect duplicates).
const findDuplicateMembers = (members, name) => {
  const normalizedName = normalizeName(name);

  if (!normalizedName) {
    return [];
  }

  return members.filter((member) =>
    slackNameCandidates(member).some((candidate) => normalizeName(candidate) === normalizedName),
  );
};

// Determines who the command is about. Order: mention <@U123> -> @handle login
// -> full name -> raw text.
const resolveUser = async ({ client, text, logger, members, directory }) => {
  const mentionId = extractMentionId(text);
  const mention = mentionId ? `<@${mentionId}>` : '';
  const handle = extractHandle(text);

  if (mentionId && client?.users?.info) {
    const user = await directory.getUser(mentionId);
    const candidates = slackNameCandidates(user);

    if (candidates.length > 0) {
      return { names: candidates, mention, userId: mentionId };
    }

    logger.error(':no_entry_sign: Error fetching Slack user:', new Error(`No profile for ${mentionId}`));
  }

  if (handle && members) {
    const normalizedHandle = normalizeName(handle);
    const match = members.find((member) => normalizeName(member.name) === normalizedHandle);

    if (match) {
      return { names: slackNameCandidates(match), mention: `<@${match.id}>`, userId: match.id };
    }
  }

  // Full name ("Jan Kowalski") - if it unambiguously points to one Slack user,
  // we attach the mention right away.
  const normalizedName = normalizeName(extractName(text));

  if (members && normalizedName) {
    const nameMatches = members.filter((member) =>
      slackNameCandidates(member).some((candidate) => normalizeName(candidate) === normalizedName),
    );

    if (nameMatches.length === 1) {
      return {
        names: slackNameCandidates(nameMatches[0]),
        mention: `<@${nameMatches[0].id}>`,
        userId: nameMatches[0].id,
      };
    }
  }

  const fallbackName = extractName(text);

  return { names: fallbackName ? [fallbackName] : [], mention, userId: '' };
};

const findSavedNameForUserId = (userMap, userId) => {
  if (!userMap || !userId) {
    return '';
  }

  for (const [key, connection] of Object.entries(userMap.read().connections || {})) {
    if (connection?.slackUserId === userId) {
      return connection.desklyName || key;
    }
  }

  return '';
};

const resolveSelf = async ({ client, command, logger, members, directory, userMap }) => {
  const userId = command?.user_id || '';
  const mention = userId ? `<@${userId}>` : '';
  const savedName = findSavedNameForUserId(userMap, userId);

  if (savedName) {
    return { names: [savedName], mention, userId };
  }

  const member = members?.find((entry) => entry.id === userId);

  if (member) {
    return { names: slackNameCandidates(member), mention, userId };
  }

  if (!userId || !client?.users?.info) {
    return { names: [], mention, userId };
  }

  const user = await directory.getUser(userId);
  const candidates = slackNameCandidates(user);

  if (candidates.length > 0) {
    return { names: candidates, mention, userId };
  }

  logger.error(':no_entry_sign: Error fetching your Slack profile:', new Error(`No profile for ${userId}`));

  return { names: [], mention, userId };
};

// Prefer Slack mention when available to avoid raw-text identity rendering.
const withMention = (value, mention) => mention || value;

// /find handler: resolves the user, then shows their reservations for today
// (or the next office day if there is nothing today).
const findUser = async ({ command, ack, respond, logger, client, userMap }) => {
  await ack();

  try {
    const apiUrl = process.env.NEXT_PUBLIC_BACKEND_URL;
    const today = zonedDateString();
    const parsed = parseFindDate({ text: command.text, today });

    if (parsed.invalid) {
      await respond({
        response_type: 'ephemeral',
        text: [
          "I couldn't understand that date.",
          'Use YYYY-MM-DD (2026-11-25), DD.MM.YYYY (25.11.2026), today, tomorrow or next <weekday>.',
          'Example: /find @Jan next tuesday',
        ].join('\n'),
      });
      return;
    }

    const directory = getDirectory(client);
    const members = await directory.getMembers();
    const isSelf = normalizeName(parsed.text) === 'me';
    const resolved = isSelf
      ? await resolveSelf({ client, command, logger, members, directory, userMap })
      : await resolveUser({ client, text: parsed.text, logger, members, directory });
    const name = resolved.names[0] || '';

    if (!name) {
      await respond({
        response_type: 'ephemeral',
        text: isSelf
          ? `I couldn't look up your Slack profile. Ask an admin to add the \`users:read\` scope, or type the full name: /find Jan Kowalski`
          : resolved.mention
            ? `I couldn't look up ${resolved.mention}. Ask an admin to add the \`users:read\` scope, or type the full name: /find Jan Kowalski`
            : 'Please enter a first and last name. Example: /find @Jan Kowalski',
      });
      return;
    }

    // When Slack did not return an ID (e.g. missing users:read scope), we fall
    // back to the persistent connection map saved during earlier matches.
    const savedUserId = userMap ? buildUserMapIndex(userMap.read()).get(normalizeName(name)) : '';
    const userId = resolved.userId || savedUserId || '';
    const mention = resolved.mention || (userId ? `<@${userId}>` : '');

    // We persist the recognized name -> Slack user ID connection.
    if (userMap && userId) {
      try {
        userMap.write(
          recordConnections({
            userMap: userMap.read(),
            matches: [{ slackUserId: userId, name }],
            slackUsers: members || [],
          }),
        );
      } catch (error) {
        logger.error(':no_entry_sign: Could not save the Slack/Deskly connection:', error);
      }
    }

    // When we do not know the Slack user ID and the name is ambiguous - ask for a mention.
    if (!userId && !extractMentionId(parsed.text) && members) {
      const duplicates = findDuplicateMembers(members, name);

      if (duplicates.length > 1) {
        const handles = duplicates.map((member) => `@${member.name || member.id}`);

        await respond({
          response_type: 'ephemeral',
          text: [
            `More than one Slack user is named "${name}": ${handles.join(', ')}.`,
            `Use a mention to pick one, e.g. /find ${handles[0]}.`,
          ].join('\n'),
        });
        return;
      }
    }

    if (!apiUrl) {
      throw new Error(':no_entry_sign: Missing NEXT_PUBLIC_BACKEND_URL');
    }

    const date = parsed.date;
    const headers = buildHeaders();

    // Prefer the fast search endpoint; fall back to legacy availability scan on API errors.
    const result = await findUserReservations({
      apiUrl,
      headers,
      names: resolved.names,
      date,
      lookaheadDays: parsed.explicit ? 0 : LOOKAHEAD_DAYS,
    }).catch(async (error) => {
      logger.error(':no_entry_sign: Reservation search failed:', error);

      return findUserReservationsLegacy({
        apiUrl,
        headers,
        names: resolved.names,
        date,
        explicit: parsed.explicit,
        logger,
      });
    });

    if (result.desks.length === 0) {
      const whenLabel = parsed.explicit ? `on ${date}` : 'for today';

      await respond({
        response_type: 'ephemeral',
        text: [
          `User ${withMention(name, mention)} has no desk reservation ${whenLabel}, or is not present at the office. :house_with_garden:`,
          result.nextOfficeDay && `Next office day: ${describeNextOfficeDay(result.nextOfficeDay)}. :office:`,
        ]
          .filter(Boolean)
          .join('\n\n'),
      });
      return;
    }

    const message = result.desks
      .map((desk) => {
        return [
          `User: ${withMention(desk.reservedBy, mention)}`,
          `Office: ${officeNames[desk.office] || desk.office || 'Unknown'}, ${describeFloor(desk.floor)}`,
        ].join('\n');
      })
      .join('\n\n');

    await respond({
      response_type: 'ephemeral',
      text: `*Reservations for ${withMention(result.desks[0].reservedBy, mention)} – ${date}*\n\n${message}`,
    });
  } catch (error) {
    logger.error(':no_entry_sign: Error searching for user:', error);

    await respond({
      response_type: 'ephemeral',
      text: ':no_entry_sign: Failed to find user reservations.',
    });
  }
};

export { extractHandle, extractMentionId, extractName, findUser, normalizeName };
