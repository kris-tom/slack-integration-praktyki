import { getDesklyDirectory } from '../../lib/deskly-directory.js';
import { buildHeaders } from '../../lib/desks.js';
import { getSlackTokenManager } from '../../lib/slack-token.js';
import { createFileStatusStore } from '../../lib/status-store.js';
import { isStatusSyncEnabled, syncOfficeStatuses } from '../../lib/status-sync.js';
import { createFileUserMap } from '../../lib/user-map.js';

// "force" / "--force" / "-f" forces re-setting all statuses.
const isForceRequested = (text = '') => /(^|\s)(force|--force|-f)(\s|$)/i.test(text);

// /status-change handler: runs the office status sync and replies with a short summary.
const statusCommand = async ({ ack, respond, client, logger, command }) => {
  await ack();

  try {
    if (!isStatusSyncEnabled()) {
      await respond({
        response_type: 'ephemeral',
        text: ':no_entry_sign: Office status sync is disabled by STATUS_SYNC_ENABLED=false.',
      });
      return;
    }

    if (!process.env.SLACK_USER_TOKEN) {
      throw new Error('Missing SLACK_USER_TOKEN (an admin user token with users.profile:write)');
    }

    const tokens = getSlackTokenManager();
    const force = isForceRequested(command?.text);

    const result = await syncOfficeStatuses({
      slackClient: client,
      getProfileToken: () => tokens.getAccessToken(),
      refreshProfileToken: () => tokens.refresh(),
      logger,
      apiUrl: process.env.NEXT_PUBLIC_BACKEND_URL,
      headers: buildHeaders(),
      store: createFileStatusStore(),
      userMap: createFileUserMap(),
      desklyDirectory: getDesklyDirectory(),
      force,
    });

    const unmatched = result.unmatched.length > 0 ? `\nNot matched to Slack: ${result.unmatched.join(', ')}` : '';

    // Names resolved by email (duplicate names).
    const emailResolved = result.emailResolved > 0 ? `\nResolved by email: ${result.emailResolved}` : '';

    // Names we could not resolve even by email.
    const ambiguous =
      result.ambiguous.length > 0
        ? `\nAmbiguous names (needs mapping, skipped): ${result.ambiguous
            .map((entry) => `${entry.name} -> ${entry.slackUserIds.map((id) => `<@${id}>`).join(', ')}`)
            .join('; ')}`
        : '';

    // Summary for the caller (ephemeral - only they see it).
    await respond({
      response_type: 'ephemeral',
      text: [
        `Office statuses synced for ${result.date}${result.forced ? ' (forced)' : ''}.`,
        `Set: ${result.updated} (working from home: ${result.workingFromHome}), cleared: ${result.cleared}, failed: ${result.failed}.`,
        `Matched users: ${result.matched}/${result.total}.${unmatched}${emailResolved}${ambiguous}`,
      ].join('\n'),
    });
  } catch (error) {
    logger.error(':no_entry_sign: Error syncing office statuses:', error);

    await respond({
      response_type: 'ephemeral',
      text: `:no_entry_sign: Failed to sync office statuses: ${error.message}`,
    });
  }
};

export { statusCommand };
