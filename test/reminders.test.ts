import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, sqliteStore } from '../src/db.ts';
import { remindersDoneKey, remindersEnabledKey, remindersSnoozeKey, runDueReminders } from '../src/reminders.ts';
import { reminderSlotDue } from '../src/time.ts';

const UID = 42;

test('reminderSlotDue matches Monday 08:00, daily 13:00 and daily 21:00 WIB once per date', () => {
  // 2026-12-28 is Monday: 08:00 WIB = 01:00 UTC
  const monMorning = new Date('2026-12-28T01:00:00Z');
  assert.equal(reminderSlotDue(monMorning, {}), 'monday_reset');
  assert.equal(reminderSlotDue(monMorning, { monday_reset: '2026-12-28' }), null);

  // Tuesday 08:00 WIB should NOT trigger monday_reset
  assert.equal(reminderSlotDue(new Date('2026-12-29T01:00:00Z'), {}), null);

  // 13:00 WIB = 06:00 UTC
  const lunch = new Date('2026-12-29T06:05:00Z');
  assert.equal(reminderSlotDue(lunch, {}), 'lunch');
  assert.equal(reminderSlotDue(lunch, { lunch: '2026-12-29' }), null);

  // 21:00 WIB = 14:00 UTC
  const evening = new Date('2026-12-29T14:00:00Z');
  assert.equal(reminderSlotDue(evening, {}), 'evening');
  assert.equal(reminderSlotDue(evening, { evening: '2026-12-29' }), null);

  // Non-slot hour (15:00 WIB = 08:00 UTC)
  assert.equal(reminderSlotDue(new Date('2026-12-29T08:00:00Z'), {}), null);
});

test('runDueReminders skips lunch when user already logged a cash expense today (0 AI calls)', async () => {
  const store = sqliteStore(openDb(':memory:'));
  await store.addExpenses(UID, 1, [{ item: 'soto', amount: 15000, category: 'Makanan', date: '2026-12-29' }]);
  let aiCalled = 0;
  const sent: string[] = [];

  const res = await runDueReminders(
    {
      store,
      userId: UID,
      personaPrompt: 'Lyta',
      generate: async () => {
        aiCalled++;
        return 'hi';
      },
      sendReminder: async (text) => sent.push(text),
    },
    new Date('2026-12-29T06:00:00Z'), // 13:00 WIB
  );

  assert.equal(res.sent, false);
  assert.equal(res.reason, 'already_logged_today');
  assert.equal(aiCalled, 0);
  assert.equal(sent.length, 0);
});

test('runDueReminders sends AI lunch nudge when empty today, is idempotent, and falls back when AI fails', async () => {
  const store = sqliteStore(openDb(':memory:'));
  const sent: string[] = [];

  const first = await runDueReminders(
    {
      store,
      userId: UID,
      personaPrompt: 'Lyta',
      generate: async () => 'Udah jam makan siang nih, jangan lupa catet makanmu ya.',
      sendReminder: async (text) => sent.push(text),
    },
    new Date('2026-12-29T06:00:00Z'), // Tue 13:00 WIB
  );
  assert.equal(first.sent, true);
  assert.equal(first.usedFallback, false);
  assert.equal(sent.length, 1);

  // Second call same slot/day must be skipped
  const dup = await runDueReminders(
    {
      store,
      userId: UID,
      personaPrompt: 'Lyta',
      generate: async () => 'duplicate',
      sendReminder: async (text) => sent.push(text),
    },
    new Date('2026-12-29T06:30:00Z'),
  );
  assert.equal(dup.sent, false);
  assert.equal(sent.length, 1);

  // Evening fallback when AI returns null
  const fallbackRes = await runDueReminders(
    {
      store,
      userId: UID,
      personaPrompt: 'Lyta',
      generate: async () => null,
      sendReminder: async (text) => sent.push(text),
    },
    new Date('2026-12-29T14:00:00Z'), // Tue 21:00 WIB
  );
  assert.equal(fallbackRes.sent, true);
  assert.equal(fallbackRes.usedFallback, true);
  assert.ok(!/\bkas\b|\bperiode\b/i.test(fallbackRes.text));
});

test('runDueReminders respects disabled, snooze, done, and weekend saving nudge', async () => {
  const store = sqliteStore(openDb(':memory:'));
  const sent: string[] = [];
  const baseDeps = {
    store,
    userId: UID,
    personaPrompt: 'Lyta',
    generate: async () => 'Pengingat malam!',
    sendReminder: async (text: string) => sent.push(text),
  };

  // Disabled
  await store.setMeta(remindersEnabledKey(UID), '0');
  assert.equal((await runDueReminders(baseDeps, new Date('2026-12-29T06:00:00Z'))).reason, 'disabled');

  // Re-enable + snooze today
  await store.setMeta(remindersEnabledKey(UID), '1');
  await store.setMeta(remindersSnoozeKey(UID), '2026-12-29');
  assert.equal((await runDueReminders(baseDeps, new Date('2026-12-29T06:00:00Z'))).reason, 'snoozed');

  // Clear snooze, mark done on Tuesday -> evening skipped
  await store.setMeta(remindersSnoozeKey(UID), '');
  await store.setMeta(remindersDoneKey(UID), '2026-12-29');
  assert.equal((await runDueReminders(baseDeps, new Date('2026-12-29T14:00:00Z'))).reason, 'evening_not_needed');

  // Friday (2026-12-25) with expense logged, but saving target behind -> evening SHOULD still trigger
  await store.addExpenses(UID, 2, [{ item: 'kopi', amount: 15000, category: 'Minuman', date: '2026-12-25' }]);
  const friRes = await runDueReminders(baseDeps, new Date('2026-12-25T14:00:00Z'));
  assert.equal(friRes.sent, true);
  assert.equal(sent.length, 1);
});
