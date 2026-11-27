import assert from 'node:assert';
import { describe, it } from 'node:test';
import {
  buildSlackEmailIndex,
  buildSlackUserIndex,
  buildStatusText,
  collectAmbiguousSlackNames,
  collectManagedSlackUserIds,
  collectStatusTargets,
  formatFloor,
  hasSlackStatus,
  isOfficeDay,
  matchTargetsToSlackUsers,
  resolveAmbiguousByEmail,
} from '../../lib/office-status.js';

describe('office status helpers', () => {
  it('formats numeric and named floors', () => {
    assert.strictEqual(formatFloor('1'), 'piętro 1');
    assert.strictEqual(formatFloor('Floor 2'), 'Floor 2');
    assert.strictEqual(formatFloor(''), '');
    assert.strictEqual(formatFloor(undefined), '');
  });

  it('builds the status text from office and floor', () => {
    assert.strictEqual(buildStatusText({ office: 'wroclaw', floor: '1' }), 'Wrocław · piętro 1');
    assert.strictEqual(buildStatusText({ office: 'zielona_gora', floor: 'Floor 2' }), 'Zielona Góra · Floor 2');
    assert.strictEqual(buildStatusText({ office: 'wroclaw' }), 'Wrocław');
  });

  it('knows office days', () => {
    assert.strictEqual(isOfficeDay('2026-11-16'), true);
    assert.strictEqual(isOfficeDay('2026-11-14'), false);
    assert.strictEqual(isOfficeDay('2026-11-15'), false);
  });

  it('detects whether a Slack profile already has a status', () => {
    assert.strictEqual(hasSlackStatus({ status_text: 'In a meeting', status_emoji: ':calendar:' }), true);
    assert.strictEqual(hasSlackStatus({ status_text: 'Working from home' }), true);
    assert.strictEqual(hasSlackStatus({ status_emoji: ':palm_tree:' }), true);
    assert.strictEqual(hasSlackStatus({ status_text: '   ', status_emoji: '' }), false);
    assert.strictEqual(hasSlackStatus({ status_text: '', status_emoji: '' }), false);
    assert.strictEqual(hasSlackStatus({}), false);
    assert.strictEqual(hasSlackStatus(undefined), false);
  });

  it('collects reserved desks and permanent assignments on office days', () => {
    const deskDetails = new Map([
      ['d1', { office: 'wroclaw', floor: '1' }],
      ['d2', { office: 'zielona_gora', floor: 'Floor 2' }],
      ['d3', { office: 'wroclaw', floor: '1' }],
    ]);
    const desks = [
      { id: 'd1', status: 'reserved', reservedBy: 'Jan Kowalski' },
      { id: 'd2', status: 'available', reservedBy: 'Anna Nowak', isPermanentAssignment: true },
      { id: 'd3', status: 'available' },
    ];

    const targets = collectStatusTargets({ desks, deskDetails, officeDay: true });

    assert.deepStrictEqual([...targets.keys()].sort(), ['anna nowak', 'jan kowalski']);
    assert.strictEqual(targets.get('jan kowalski').text, 'Wrocław · piętro 1');
    assert.strictEqual(targets.get('anna nowak').text, 'Zielona Góra · Floor 2');
  });

  it('skips permanent assignments outside office days but keeps reservations', () => {
    const deskDetails = new Map([
      ['d1', { office: 'wroclaw', floor: '1' }],
      ['d2', { office: 'zielona_gora', floor: 'Floor 2' }],
    ]);
    const desks = [
      { id: 'd1', status: 'reserved', reservedBy: 'Jan Kowalski' },
      { id: 'd2', status: 'available', reservedBy: 'Anna Nowak', isPermanentAssignment: true },
    ];

    const targets = collectStatusTargets({ desks, deskDetails, officeDay: false });

    assert.deepStrictEqual([...targets.keys()], ['jan kowalski']);
  });

  it('indexes Slack users by every known name and matches targets', () => {
    const userIndex = buildSlackUserIndex([
      { id: 'U1', real_name: 'Jan Kowalski', profile: { display_name: 'jkowalski' } },
      { id: 'U2', name: 'anna.nowak', profile: { real_name: 'Anna Nowak' } },
      { id: 'U3', is_bot: true, real_name: 'Deskly Bot' },
      { id: 'U4', deleted: true, real_name: 'Old User' },
    ]);
    const targets = new Map([
      ['jan kowalski', { name: 'Jan Kowalski', text: 'Wrocław · piętro 1' }],
      ['anna nowak', { name: 'Anna Nowak', text: 'Zielona Góra · Floor 2' }],
      ['deskly bot', { name: 'Deskly Bot', text: 'x' }],
    ]);

    const matches = matchTargetsToSlackUsers({ targets, userIndex });

    assert.deepStrictEqual(matches, [
      { slackUserId: 'U1', name: 'Jan Kowalski', text: 'Wrocław · piętro 1' },
      { slackUserId: 'U2', name: 'Anna Nowak', text: 'Zielona Góra · Floor 2' },
    ]);
  });

  it('detects names shared by more than one Slack user', () => {
    const ambiguous = collectAmbiguousSlackNames([
      { id: 'U1', real_name: 'Jan Kowalski', name: 'jankowalski' },
      { id: 'U2', real_name: 'Jan Kowalski', name: 'jan.kowalski' },
      { id: 'U3', real_name: 'Anna Nowak' },
      { id: 'U4', is_bot: true, real_name: 'Jan Kowalski' },
    ]);

    assert.deepStrictEqual([...ambiguous.keys()], ['jan kowalski']);
    assert.deepStrictEqual(ambiguous.get('jan kowalski').sort(), ['U1', 'U2']);
  });

  it('does not treat one user with several matching name fields as ambiguous', () => {
    const ambiguous = collectAmbiguousSlackNames([{ id: 'U1', real_name: 'Jan Kowalski', name: 'jan.kowalski' }]);

    assert.strictEqual(ambiguous.size, 0);
  });

  it('skips ambiguous names when building the Slack index', () => {
    const userIndex = buildSlackUserIndex([
      { id: 'U1', real_name: 'Jan Kowalski' },
      { id: 'U2', real_name: 'Jan Kowalski' },
      { id: 'U3', real_name: 'Anna Nowak' },
    ]);

    assert.strictEqual(userIndex.has('jan kowalski'), false);
    assert.strictEqual(userIndex.get('anna nowak'), 'U3');
  });

  it('indexes Slack emails ignoring case and blank values', () => {
    const index = buildSlackEmailIndex([
      { id: 'U1', profile: { email: 'Jan.Kowalski@Example.com ' } },
      { id: 'U2', profile: {} },
      { id: 'U3', is_bot: true, profile: { email: 'bot@example.com' } },
    ]);

    assert.deepStrictEqual(index.get('jan.kowalski@example.com'), ['U1']);
    assert.strictEqual(index.size, 1);
  });

  it('resolves an ambiguous name through the Deskly email', () => {
    const { resolved, unresolved } = resolveAmbiguousByEmail({
      ambiguous: [{ name: 'Jan Kowalski', slackUserIds: ['U1', 'U2'] }],
      desklyUsers: [{ name: 'Jan Kowalski', email: 'jan.kowalski@example.com' }],
      slackUsers: [
        { id: 'U1', profile: { email: 'jan.kowalski@example.com' } },
        { id: 'U2', profile: { email: 'j.kowalski@example.com' } },
      ],
    });

    assert.deepStrictEqual(resolved, [
      {
        slackUserId: 'U1',
        name: 'Jan Kowalski',
        email: 'jan.kowalski@example.com',
        slackUserIds: ['U1', 'U2'],
      },
    ]);
    assert.deepStrictEqual(unresolved, []);
  });

  it('leaves a name ambiguous when Deskly has several users with that name', () => {
    const { resolved, unresolved } = resolveAmbiguousByEmail({
      ambiguous: [{ name: 'Jan Kowalski', slackUserIds: ['U1', 'U2'] }],
      desklyUsers: [
        { name: 'Jan Kowalski', email: 'jan.kowalski@example.com' },
        { name: 'Jan Kowalski', email: 'j.kowalski@example.com' },
      ],
      slackUsers: [
        { id: 'U1', profile: { email: 'jan.kowalski@example.com' } },
        { id: 'U2', profile: { email: 'j.kowalski@example.com' } },
      ],
    });

    assert.deepStrictEqual(resolved, []);
    assert.strictEqual(unresolved[0].reason, 'multiple-deskly-users');
  });

  it('leaves a name ambiguous when Deskly has no email for it', () => {
    const { resolved, unresolved } = resolveAmbiguousByEmail({
      ambiguous: [{ name: 'Jan Kowalski', slackUserIds: ['U1', 'U2'] }],
      desklyUsers: [{ name: 'Anna Nowak', email: 'anna.nowak@example.com' }],
      slackUsers: [{ id: 'U1', profile: { email: 'jan.kowalski@example.com' } }],
    });

    assert.deepStrictEqual(resolved, []);
    assert.strictEqual(unresolved[0].reason, 'no-deskly-email');
  });

  it('leaves a name ambiguous when no email matches', () => {
    const { resolved, unresolved } = resolveAmbiguousByEmail({
      ambiguous: [{ name: 'Jan Kowalski', slackUserIds: ['U1', 'U2'] }],
      desklyUsers: [{ name: 'Jan Kowalski', email: 'jan.kowalski@example.com' }],
      slackUsers: [{ id: 'U1', profile: { email: 'other@example.com' } }],
    });

    assert.deepStrictEqual(resolved, []);
    assert.strictEqual(unresolved[0].reason, 'no-email-match');
  });

  it('leaves a name ambiguous when several Slack users share the Deskly email', () => {
    const { resolved, unresolved } = resolveAmbiguousByEmail({
      ambiguous: [{ name: 'Jan Kowalski', slackUserIds: ['U1', 'U2'] }],
      desklyUsers: [{ name: 'Jan Kowalski', email: 'shared@example.com' }],
      slackUsers: [
        { id: 'U1', profile: { email: 'shared@example.com' } },
        { id: 'U2', profile: { email: 'shared@example.com' } },
      ],
    });

    assert.deepStrictEqual(resolved, []);
    assert.strictEqual(unresolved[0].reason, 'multiple-email-matches');
  });

  it('collects managed Slack users and skips bots, deleted users and Slackbot', () => {
    const ids = collectManagedSlackUserIds([
      { id: 'U1', real_name: 'Jan Kowalski' },
      { id: 'U2', is_bot: true, real_name: 'Deskly Bot' },
      { id: 'U3', deleted: true, real_name: 'Old User' },
      { id: 'USLACKBOT', real_name: 'Slackbot' },
      { id: 'U4', name: 'anna.nowak' },
      { real_name: 'No Id' },
      null,
    ]);

    assert.deepStrictEqual([...ids].sort(), ['U1', 'U4']);
  });
});
