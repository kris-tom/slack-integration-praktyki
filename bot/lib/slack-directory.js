const DEFAULT_TTL_MS = 10 * 60 * 1000;

// In-memory Slack directory cache to avoid repeated users.list/users.info calls.
export const createSlackDirectory = ({ client, ttlMs = DEFAULT_TTL_MS, now = Date.now } = {}) => {
  let members = null;
  let expiresAt = 0;
  let pending = null;
  const usersById = new Map();

  const isFresh = () => members !== null && now() < expiresAt;

  const loadMembers = async () => {
    if (!client?.users?.list) {
      return null;
    }

    const result = [];
    let cursor;

    do {
      const response = await client.users.list({ limit: 200, ...(cursor ? { cursor } : {}) });
      result.push(...(response.members || []));
      cursor = response.response_metadata?.next_cursor || '';
    } while (cursor);

    return result.filter((member) => member?.id && !member.deleted && !member.is_bot);
  };

  const storeMembers = (result) => {
    members = result;
    expiresAt = now() + ttlMs;

    for (const member of members) {
      usersById.set(member.id, member);
    }

    return members;
  };

  return {
    getMembers: async () => {
      if (isFresh()) {
        return members;
      }

      if (pending) {
        return pending;
      }

      // On refresh failure, keep the last known list instead of failing the command.
      pending = loadMembers()
        .then(storeMembers)
        .catch(() => members)
        .finally(() => {
          pending = null;
        });

      return pending;
    },
    getUser: async (userId) => {
      if (!userId) {
        return null;
      }

      const cached = usersById.get(userId);

      if (cached) {
        return cached;
      }

      if (!client?.users?.info) {
        return null;
      }

      try {
        const { user } = await client.users.info({ user: userId });

        if (user?.id) {
          usersById.set(user.id, user);

          if (members && !user.deleted && !user.is_bot && !members.some((member) => member.id === user.id)) {
            members = [...members, user];
          }
        }

        return user || null;
      } catch {
        return null;
      }
    },
  };
};
