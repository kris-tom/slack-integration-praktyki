// Time zone of the offices (statuses are set in Warsaw time).
export const WARSAW_TIME_ZONE = 'Europe/Warsaw';

// Formatter that returns date parts in a given zone.
const formatterFor = (timeZone) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

// Splits a date into parts (year, month, day, hour...) in a given zone.
export const zonedParts = (date = new Date(), timeZone = WARSAW_TIME_ZONE) => {
  const parts = Object.fromEntries(
    formatterFor(timeZone)
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );

  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
};

const pad = (value, length = 2) => String(value).padStart(length, '0');

// Date in YYYY-MM-DD format in Warsaw time (this is the date the API uses).
export const zonedDateString = (date = new Date(), timeZone = WARSAW_TIME_ZONE) => {
  const { year, month, day } = zonedParts(date, timeZone);

  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
};

// Milliseconds left until the next full `hour` in a given zone.
export const msUntilNextZonedHour = (hour, now = new Date(), timeZone = WARSAW_TIME_ZONE) => {
  const current = zonedParts(now, timeZone);
  const wallClockNow = Date.UTC(
    current.year,
    current.month - 1,
    current.day,
    current.hour,
    current.minute,
    current.second,
  );
  const zoneOffset = wallClockNow - now.getTime();
  let target = Date.UTC(current.year, current.month - 1, current.day, hour, 0, 0) - zoneOffset;

  if (target <= now.getTime()) {
    target += 24 * 60 * 60 * 1000;
  }

  return target - now.getTime();
};
