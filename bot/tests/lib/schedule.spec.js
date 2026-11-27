import assert from 'node:assert';
import { describe, it } from 'node:test';
import { msUntilNextZonedHour, zonedDateString, zonedParts } from '../../lib/schedule.js';

describe('schedule helpers', () => {
  it('formats the Warsaw date for a UTC instant', () => {
    assert.strictEqual(zonedDateString(new Date('2026-11-16T23:30:00.000Z')), '2026-11-17');
    assert.strictEqual(zonedDateString(new Date('2026-11-16T10:00:00.000Z')), '2026-11-16');
  });

  it('reads the Warsaw wall clock', () => {
    const parts = zonedParts(new Date('2026-11-16T07:00:00.000Z'));

    assert.strictEqual(parts.hour, 8);
    assert.strictEqual(parts.minute, 0);
  });

  it('computes the delay to the next daily hour in Warsaw', () => {
    const delay = msUntilNextZonedHour(9, new Date('2026-11-16T07:00:00.000Z'));

    assert.strictEqual(delay, 60 * 60 * 1000);
  });

  it('rolls over to the next day when the hour has passed', () => {
    const delay = msUntilNextZonedHour(9, new Date('2026-11-16T08:00:00.000Z'));

    assert.strictEqual(delay, 24 * 60 * 60 * 1000);
  });
});
