import { App, LogLevel } from '@slack/bolt';
import { config } from 'dotenv';
import { getDesklyDirectory } from './lib/deskly-directory.js';
import { buildHeaders } from './lib/desks.js';
import { startStatusScheduler } from './lib/scheduler.js';
import { getSlackTokenManager } from './lib/slack-token.js';
import { createFileStatusStore } from './lib/status-store.js';
import { isStatusSyncEnabled, syncOfficeStatuses } from './lib/status-sync.js';
import { createFileUserMap } from './lib/user-map.js';
import { registerListeners } from './listeners/index.js';

config();

// Log level defaults to INFO; override it with SLACK_LOG_LEVEL (error|warn|info|debug).
const logLevel = LogLevel[process.env.SLACK_LOG_LEVEL] ?? LogLevel.INFO;

/** Bolt app initialization (Socket Mode) */
const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  socketMode: true,
  appToken: process.env.SLACK_APP_TOKEN,
  logLevel,
  clientOptions: {
    slackApiUrl: process.env.SLACK_API_URL,
  },
});

/** Register listeners (commands /list, /find, /status-change) */
registerListeners(app);

/** Start the app */
(async () => {
  try {
    await app.start();
    app.logger.info('⚡️ Bolt app is running!');

    // The scheduler runs only when we have a user token (to set statuses)
    // and the Deskly backend URL.
    if (isStatusSyncEnabled() && process.env.SLACK_USER_TOKEN && process.env.NEXT_PUBLIC_BACKEND_URL) {
      const tokens = getSlackTokenManager();

      startStatusScheduler({
        intervalMinutes: Number(process.env.STATUS_SYNC_INTERVAL_MINUTES || 30),
        dailyHour: Number(process.env.STATUS_DAILY_HOUR || 9),
        logger: app.logger,
        runSync: () =>
          syncOfficeStatuses({
            slackClient: app.client,
            getProfileToken: () => tokens.getAccessToken(),
            refreshProfileToken: () => tokens.refresh(),
            logger: app.logger,
            apiUrl: process.env.NEXT_PUBLIC_BACKEND_URL,
            headers: buildHeaders(),
            store: createFileStatusStore(),
            userMap: createFileUserMap(),
            desklyDirectory: getDesklyDirectory(),
          }),
      });
    } else if (!isStatusSyncEnabled()) {
      app.logger.warn('Office status sync disabled by STATUS_SYNC_ENABLED=false.');
    } else {
      app.logger.warn(
        'Office status scheduler disabled: set SLACK_USER_TOKEN and NEXT_PUBLIC_BACKEND_URL to enable it.',
      );
    }
  } catch (error) {
    app.logger.error('Failed to start the app', error);
  }
})();
