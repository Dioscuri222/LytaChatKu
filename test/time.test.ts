import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wibDate, addDays, weeklyDue } from '../src/time.ts';

test('wibDate uses UTC+7, so 18:00 UTC is already tomorrow in Jakarta', () => {
  assert.equal(wibDate(new Date('2026-12-15T16:59:00Z')), '2026-12-15');
  assert.equal(wibDate(new Date('2026-12-15T17:00:00Z')), '2026-12-16');
});

test('addDays crosses month and year boundaries', () => {
  assert.equal(addDays('2026-12-15', -6), '2026-12-09');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
});

test('weeklyDue fires on Sunday from 20:00 WIB, once per Sunday', () => {
  // 2026-12-20 is a Sunday. 13:00 UTC = 20:00 WIB.
  assert.equal(weeklyDue(new Date('2026-12-20T12:59:00Z'), null), null);
  assert.equal(weeklyDue(new Date('2026-12-20T13:00:00Z'), null), '2026-12-20');
  assert.equal(weeklyDue(new Date('2026-12-20T16:00:00Z'), '2026-12-20'), null);
  assert.equal(weeklyDue(new Date('2026-12-20T16:00:00Z'), '2026-12-13'), '2026-12-20');
  assert.equal(weeklyDue(new Date('2026-12-21T13:00:00Z'), null), null);
});
