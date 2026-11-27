import { msUntilNextZonedHour } from './schedule.js';

// Starts the recurring status sync:
//  * every `intervalMinutes` (30 min by default),
//  * plus once a day at `dailyHour` (9:00 Warsaw time by default).
export const startStatusScheduler = ({ runSync, logger, intervalMinutes = 30, dailyHour = 9 }) => {
  const run = () => {
    Promise.resolve()
      .then(runSync)
      .catch((error) => logger?.error(':no_entry_sign: Scheduled office status sync failed:', error));
  };

  // "Safety" interval - catches changes during the day.
  const intervalId = setInterval(run, intervalMinutes * 60 * 1000);
  intervalId.unref?.();

  let dailyId;

  // Daily run at a fixed hour; after each run we schedule the next one.
  const scheduleDaily = () => {
    dailyId = setTimeout(() => {
      run();
      scheduleDaily();
    }, msUntilNextZonedHour(dailyHour));

    dailyId.unref?.();
  };

  scheduleDaily();

  return {
    stop: () => {
      clearInterval(intervalId);
      clearTimeout(dailyId);
    },
  };
};
