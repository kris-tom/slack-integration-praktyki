import { zonedDateString } from './schedule.js';

// Optional date argument for /find, e.g. "/find @Jan next tuesday".
//
// Supported forms (case-insensitive):
//   * 2026-11-25
//   * 25.11.2026, 25/11/2026, 25-11-2026
//   * today / tomorrow / dzisiaj / jutro
//   * next <weekday> / nastepny <weekday> (English and Polish weekday names)
//
// A bare weekday name is NOT treated as a date, so a surname like "Sobota"
// keeps working as a name. Weekdays require the "next" prefix.

// Weekday name -> JavaScript day number (0 = Sunday). English and Polish.
const WEEKDAYS = {
  sunday: 0,
  sun: 0,
  niedziela: 0,
  monday: 1,
  mon: 1,
  poniedzialek: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wtorek: 2,
  wednesday: 3,
  wed: 3,
  sroda: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  czwartek: 4,
  friday: 5,
  fri: 5,
  piatek: 5,
  saturday: 6,
  sat: 6,
  sobota: 6,
};

// Words that mean "today"/"tomorrow" and how many days they shift the date.
const RELATIVE = {
  today: 0,
  dzisiaj: 0,
  dzis: 0,
  tomorrow: 1,
  tommorow: 1,
  tomorow: 1,
  jutro: 1,
};

// Prefixes that mark a weekday, e.g. "next tuesday" / "nastepny wtorek".
const NEXT_WORDS = new Set(['next', 'nastepny']);

// Prepositions dropped together with a weekday, e.g. "w nastepny wtorek".
const PREPOSITIONS = new Set(['w', 'we', 'na', 'o']);

// Matches a numeric date with . / - separators (1-4 digit year on either side).
const NUMERIC_DATE = /(?<!\d)(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})(?!\d)/;

const pad = (value, length = 2) => String(value).padStart(length, '0');

// Lowercases and strips Polish diacritics, so "Środa" and "piątek" match too.
const foldWord = (value = '') =>
  value
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

const shiftIso = (isoDate, days) => {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);

  return date.toISOString().slice(0, 10);
};

// Validates a year/month/day triple (rejects e.g. 2026-02-30) and returns ISO.
const toIsoDate = (year, month, day) => {
  const date = new Date(Date.UTC(year, month - 1, day));
  const valid = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;

  return valid ? `${pad(year, 4)}-${pad(month)}-${pad(day)}` : null;
};

const tidy = (value) => value.replace(/\s+/g, ' ').trim();

// Removes the first occurrence of `match` and tidies the remaining spaces.
const withoutMatch = (text, match) => tidy(text.slice(0, match.index) + text.slice(match.index + match[0].length));

const levenshtein = (left, right) => {
  if (left === right) {
    return 0;
  }

  if (!left.length || !right.length) {
    return Math.max(left.length, right.length);
  }

  const prev = Array.from({ length: right.length + 1 }, (_, index) => index);

  for (let i = 1; i <= left.length; i += 1) {
    let diagonal = prev[0];
    prev[0] = i;

    for (let j = 1; j <= right.length; j += 1) {
      const temp = prev[j];
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diagonal + cost);
      diagonal = temp;
    }
  }

  return prev[right.length];
};

const closeRelative = (value) => {
  if (value.length < 4) {
    return null;
  }

  let best = null;

  for (const [key, delta] of Object.entries(RELATIVE)) {
    const distance = levenshtein(value, key);

    if (distance > 1) {
      continue;
    }

    if (!best || distance < best.distance) {
      best = { key, delta, distance };
    }
  }

  return best?.delta ?? null;
};

// Parses the optional date argument. Returns the ISO date (today by default),
// the remaining text (the user name) and flags:
//   explicit - a date argument was found,
//   invalid  - a date-like token was found but is not a real date.
export const parseFindDate = ({ text = '', today = zonedDateString() } = {}) => {
  const raw = String(text ?? '');
  const numeric = raw.match(NUMERIC_DATE);

  if (numeric) {
    const [, first, second, third] = numeric;
    const iso =
      first.length === 4
        ? toIsoDate(Number(first), Number(second), Number(third))
        : third.length === 4
          ? toIsoDate(Number(third), Number(second), Number(first))
          : null;

    if (!iso) {
      return { date: today, text: tidy(raw), explicit: false, invalid: true };
    }

    return { date: iso, text: withoutMatch(raw, numeric), explicit: true, invalid: false };
  }

  const words = raw.split(/\s+/).filter(Boolean);

  for (let index = 0; index < words.length; index += 1) {
    const folded = foldWord(words[index]);
    const nextFolded = foldWord(words[index + 1] || '');
    const isNextPrefix = NEXT_WORDS.has(folded) && Object.hasOwn(WEEKDAYS, nextFolded);

    if (isNextPrefix) {
      const todayDay = new Date(`${today}T00:00:00.000Z`).getUTCDay();
      const delta = (WEEKDAYS[nextFolded] - todayDay + 7) % 7 || 7;
      const start = index > 0 && PREPOSITIONS.has(foldWord(words[index - 1])) ? index - 1 : index;
      const rest = words.filter((_, i) => i < start || i >= index + 2).join(' ');

      return { date: shiftIso(today, delta), text: tidy(rest), explicit: true, invalid: false };
    }

    if (Object.hasOwn(RELATIVE, folded)) {
      const rest = words.filter((_, i) => i !== index).join(' ');

      return { date: shiftIso(today, RELATIVE[folded]), text: tidy(rest), explicit: true, invalid: false };
    }

    const fuzzyRelative = closeRelative(folded);

    if (fuzzyRelative !== null) {
      const rest = words.filter((_, i) => i !== index).join(' ');

      return { date: shiftIso(today, fuzzyRelative), text: tidy(rest), explicit: true, invalid: false };
    }
  }

  return { date: today, text: tidy(raw), explicit: false, invalid: false };
};
