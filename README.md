# Deskly Slack Bot

A Slack app (Bolt for JavaScript, Socket Mode) that connects Slack to Deskly:

- `/list <office>` - people who have a desk reserved in a given office today, grouped by floor.
- `/find <@user | name | me> [date]` - desk reservations for a user on a given day (`me` uses your Slack profile name; today by default, or the next office day).
- `/status-change [force]` - syncs Slack profiles with today's desk reservations.
- An optional background scheduler that runs the same sync every 30 minutes and once a day.

## Prerequisites

- Node.js 18 or newer.
- A Slack workspace where you can install apps.
- The Deskly backend running and reachable from the bot.
- Socket Mode enabled; no public URL or webhooks are required.
- PostgreSQL access is optional; it is only used to resolve duplicate names by email.

## Setup

1. Create the app from `manifest.json` and install it in your workspace. Socket Mode and the required scopes (`users:read`, `users:read.email`, `users.profile:read`, `users.profile:write`) are already configured there. `SLACK_BOT_TOKEN` must be the bot token (`xoxb-...`); a user token (`xoxp-...`) belongs only in `SLACK_USER_TOKEN`.
2. Rename `.env.sample` to `.env` and fill in the values:
   - `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN` - from your app configuration.
   - `SLACK_USER_TOKEN` - an Owner/Admin user token (`xoxp-...`) with `users.profile:write`, used to write statuses; an Owner/Admin role is required to change other people's statuses (`SLACK_USER_REFRESH_TOKEN` too, if token rotation is enabled).
   - `NEXT_PUBLIC_BACKEND_URL` - the Deskly backend URL: `http://localhost:3001` locally or `https://deskly-backend.kube.sslocal.com` in production.
   - `BACKEND_API_TOKEN` (or `OKTA_ACCESS_TOKEN`) - bearer token for Deskly API calls; required for `/list`, `/find` and status sync. A token copied from a Deskly login session expires after about an hour, so use a long-lived token for continuous runs.
   - `POSTGRES_*` - optional; enables the email tie-breaker for duplicate names.
   - `STATUS_SYNC_ENABLED` - set to `false` to disable both `/status-change` and the scheduler; unset defaults to `true`, but `.env.sample` ships with `false`.
   - `STATUS_SYNC_INTERVAL_MINUTES` (default `30`) and `STATUS_DAILY_HOUR` (default `9`, Warsaw time) - scheduler settings.
   - `STATUS_STATE_PATH`, `STATUS_TOKEN_PATH`, `SLACK_USER_MAP_PATH` - optional overrides for local state files.
   - `SLACK_LOG_LEVEL` - `error`, `warn`, `info` (default), or `debug`.
3. Install dependencies:

   ```sh
   npm install
   ```

## Running

```sh
npm start
```

For development with automatic restarts:

```sh
npm run dev
```

`npm run dev` uses `node --watch`. `npm start` does not reload on code changes, so restart the process after editing files.

The scheduler starts only when `STATUS_SYNC_ENABLED` is not `false` and both `SLACK_USER_TOKEN` and `NEXT_PUBLIC_BACKEND_URL` are set. Without them the bot answers commands but does not change Slack statuses. `/status-change` also refuses to run when `STATUS_SYNC_ENABLED=false`. Restart the process after changing `.env`.

## Production

- Integrate with the real Slack workspace and the production Deskly backend: install `manifest.json`, set `NEXT_PUBLIC_BACKEND_URL` to `https://deskly-backend.kube.sslocal.com`, set `BACKEND_API_TOKEN` to a long-lived Okta access token, set `SLACK_BOT_TOKEN` to the `xoxb-...` bot token and `SLACK_USER_TOKEN` to an Owner/Admin `xoxp-...` token, and set `SLACK_APP_TOKEN` to the `xapp-...` app token. Set `STATUS_SYNC_ENABLED=true` only after those tokens are correct, then restart and verify with `/list`, `/find me` and `/status-change`. Point `POSTGRES_*` at the production database only if the email tie-breaker is needed.

## Commands

### `/list <office>`

Lists people with a desk reservation or a permanent assignment in the chosen office today, grouped by floor. With an unknown or missing office name the bot replies with the available options.

```
/list Wrocław
/list Zielona Góra
```

Example output:

```text
2026-11-26 , Wrocław

Floor 1
Anna Nowak

Floor 2
Krzysztof Długosz
```

### `/find <@user | name | me> [date]`

Finds reservations for a person on a given day. Accepts a Slack mention, an `@handle`, a full name, or `me` to use your own Slack profile name. The date is optional: `YYYY-MM-DD`, `DD.MM.YYYY`, `today`, `tomorrow` or `next <weekday>` (English or Polish). Without a date the command checks today; if there is no reservation, it looks up to 14 days ahead for the next office day (weekends are skipped). An explicit date with no reservation does not trigger that lookahead. Responses include `Office: <city>, Floor <n>`.

The Slack user directory is cached for 10 minutes. If a refresh hits a Slack rate limit, the last known list is reused until the cache expires.

```
/find me
/find me tomorrow
/find @Jan Kowalski
/find jan.kowalski
/find Jan Kowalski
/find @Jan Kowalski 2026-11-25
/find Jan Kowalski 25.11.2026
/find @Jan Kowalski next tuesday
```

### `/status-change [force]`

Runs the status sync immediately. It is disabled while `STATUS_SYNC_ENABLED=false`. `force`, `--force`, or `-f` re-applies all statuses even when they already match. The reply is ephemeral and shows how many users were updated, cleared, failed, or left unmatched.

## What the status sync does

For each managed Slack member (everyone except bots, deleted accounts and `USLACKBOT`):

- If they have a desk reservation (or a permanent assignment on an office day),
  the status becomes `:office:` with `{office} · {floor}`.
- Otherwise the status becomes `:house_with_garden:` with `Working from home`.

People are matched to Slack accounts by **normalized name**. The same name can be
spelled differently across systems ("Krzysztof Długosz", "krzysztof.dlugosz"), so
both sides are normalized before comparison.

### Duplicate names

If two or more Slack users share a name, the bot does not guess - it skips those
profiles and reports the name in the command response. Such a name is resolved
automatically only when it is unambiguous:

- Deskly has exactly one user with that name, **and**
- exactly one Slack user has the same email (`profile.email`).

The email is only a tie-breaker, never the primary key. Deskly emails are read
directly from Postgres (the backend API does not expose them), so this works only
when the `POSTGRES_*` variables are set; otherwise duplicate names are reported
and left for manual resolution.

### Connection map

Successful matches are persisted to `.slack-user-map.json` (path overridable with
`SLACK_USER_MAP_PATH`). Entries there take priority over the live Slack name scan,
so you can fix or override an assignment by editing the file.

## Local state

- `.office-status-state.json` - last applied status per Slack user, used to skip no-op updates (`STATUS_STATE_PATH`).
- `.office-status-tokens.json` - refreshed user token state when rotation is enabled (`STATUS_TOKEN_PATH`).
- `.slack-user-map.json` - Slack <-> Deskly connection map (`SLACK_USER_MAP_PATH`).

All three files are ignored by Git. Delete them to reset the bot's memory.

## Linting and tests

```sh
npm run lint
npm test
```

## Troubleshooting

### The bot does not answer slash commands

Check that the app is installed in the workspace, Socket Mode is enabled, `SLACK_APP_TOKEN` starts with `xapp-`, and `SLACK_BOT_TOKEN` starts with `xoxb-`.

### `/status-change` is disabled or reports a missing token

`STATUS_SYNC_ENABLED` must not be `false`. `SLACK_USER_TOKEN` must be an Owner/Admin user token (`xoxp-...`) with `users.profile:write`; a bot token cannot write Slack profiles. Restart the bot after changing either value.

### `/find` reports `missing_scope: users:read`

`SLACK_BOT_TOKEN` is probably a user token. Copy the Bot User OAuth Token (`xoxb-...`) from `OAuth & Permissions` and keep `xoxp-...` only in `SLACK_USER_TOKEN`.

### Backend calls return `401`

The Deskly token expired. Refresh `BACKEND_API_TOKEN` (or `OKTA_ACCESS_TOKEN`) and restart the bot.

### Names are unmatched or ambiguous

Use a mention with `/find` to save the Slack/Deskly connection in `.slack-user-map.json`, or set the `POSTGRES_*` variables so the bot can use email as a tie-breaker.

## Project structure

- `app.js` - entry point: starts Bolt and the status scheduler.
- `listeners/commands` - `/list`, `/find`, `/status-change`.
- `listeners/events`, `listeners/messages` - app home tab and greeting replies.
- `lib/desks.js` - name normalization and Deskly backend helpers.
- `lib/office-status.js` - status targets, Slack indexes, duplicate handling.
- `lib/status-sync.js` - the main sync flow.
- `lib/scheduler.js`, `lib/schedule.js` - recurring runs (Warsaw time).
- `lib/status-store.js` - last applied status per Slack user.
- `lib/slack-token.js` - user token storage and rotation.
- `lib/user-map.js` - persistent Slack <-> Deskly connection map.
- `lib/deskly-directory.js` - Deskly user emails (Postgres) for tie-breaking.
