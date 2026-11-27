import assert from 'node:assert';
import { describe, it } from 'node:test';
import { parseFindDate } from '../../lib/find-date.js';

// 2026-11-18 is a Wednesday.
const TODAY = '2026-11-18';

describe('find date argument', () => {
  it('defaults to today and keeps the whole text as the name', () => {
    const result = parseFindDate({ text: '@Jan Kowalski', today: TODAY });

    assert.strictEqual(result.date, TODAY);
    assert.strictEqual(result.text, '@Jan Kowalski');
    assert.strictEqual(result.explicit, false);
    assert.strictEqual(result.invalid, false);
  });

  it('parses an ISO date and strips it from the name', () => {
    const result = parseFindDate({ text: '@Jan Kowalski 2026-11-25', today: TODAY });

    assert.strictEqual(result.date, '2026-11-25');
    assert.strictEqual(result.text, '@Jan Kowalski');
    assert.strictEqual(result.explicit, true);
  });

  it('parses dotted, slashed and dashed dates', () => {
    assert.strictEqual(parseFindDate({ text: 'Jan 25.11.2026', today: TODAY }).date, '2026-11-25');
    assert.strictEqual(parseFindDate({ text: 'Jan 25/11/2026', today: TODAY }).date, '2026-11-25');
    assert.strictEqual(parseFindDate({ text: 'Jan 25-11-2026', today: TODAY }).date, '2026-11-25');
  });

  it('parses relative words in English and Polish', () => {
    assert.strictEqual(parseFindDate({ text: 'Jan tomorrow', today: TODAY }).date, '2026-11-19');
    assert.strictEqual(parseFindDate({ text: 'Jan tommorow', today: TODAY }).date, '2026-11-19');
    assert.strictEqual(parseFindDate({ text: 'Jan tomorow', today: TODAY }).date, '2026-11-19');
    assert.strictEqual(parseFindDate({ text: 'Jan jutro', today: TODAY }).date, '2026-11-19');
    assert.strictEqual(parseFindDate({ text: 'Jan dzisiaj', today: TODAY }).date, TODAY);
    assert.strictEqual(parseFindDate({ text: 'Jan today', today: TODAY }).date, TODAY);
  });

  it('parses next weekday and drops the surrounding words', () => {
    const english = parseFindDate({ text: '@Jan next tuesday', today: TODAY });
    const polish = parseFindDate({ text: '@Jan nastepny wtorek', today: TODAY });
    const withPreposition = parseFindDate({ text: 'w następny wtorek @Jan', today: TODAY });

    // Wednesday 2026-11-18 -> Tuesday 2026-11-24.
    assert.strictEqual(english.date, '2026-11-24');
    assert.strictEqual(english.text, '@Jan');
    assert.strictEqual(polish.date, '2026-11-24');
    assert.strictEqual(polish.text, '@Jan');
    assert.strictEqual(withPreposition.date, '2026-11-24');
    assert.strictEqual(withPreposition.text, '@Jan');
  });

  it('does not treat a bare weekday-like surname as a date', () => {
    const result = parseFindDate({ text: 'Anna Sobota', today: TODAY });

    assert.strictEqual(result.date, TODAY);
    assert.strictEqual(result.text, 'Anna Sobota');
    assert.strictEqual(result.explicit, false);
  });

  it('flags an impossible date as invalid', () => {
    const result = parseFindDate({ text: 'Jan 2026-02-30', today: TODAY });

    assert.strictEqual(result.invalid, true);
    assert.strictEqual(result.explicit, false);
  });
});
