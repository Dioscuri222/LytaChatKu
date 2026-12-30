import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentTurnResult } from '../src/agent.ts';
import { buildReminderKeyboard, buildTurnKeyboard, escapeHtml, formatAgentReplyHtml } from '../src/format.ts';

function sampleTurn(overrides: Partial<AgentTurnResult> = {}): AgentTurnResult {
  return {
    ok: true,
    intent: 'expense',
    reply: 'Udah kucatet ya <3 & jangan boros.',
    batchId: 77,
    today: '2026-12-30',
    weekFrom: '2026-12-28',
    applied: {
      added: [{ id: 101, item: 'soto ayam', amount: 15000, category: 'Makanan', date: '2026-12-30', kind: 'expense' }],
      edited: [],
      deleted: [],
    },
    budgetAlert: '',
    stats: {
      income: 300000,
      cashExpense: 50000,
      savingIn: 60000,
      savingOut: 0,
      cashRemaining: 190000,
      savingsNet: 60000,
      savingTarget: 120000,
    },
    ...overrides,
  };
}

test('escapeHtml escapes angle brackets and ampersands safely', () => {
  assert.equal(escapeHtml('<script>&"ok"</script>'), '&lt;script&gt;&amp;"ok"&lt;/script&gt;');
});

test('formatAgentReplyHtml renders HTML card with escaped text and no kas/periode', () => {
  const html = formatAgentReplyHtml(
    sampleTurn({
      applied: {
        added: [{ id: 101, item: 'soto ayam', amount: 15000, category: 'Makanan', date: '2026-12-30', kind: 'expense' }],
        edited: [{ id: 99, item: 'kopi', amount: 18000, category: 'Minuman', date: '2026-12-30', kind: 'expense' }],
        deleted: [{ id: 98, item: 'es teh', amount: 5000, category: 'Minuman', date: '2026-12-30', kind: 'expense' }],
        budgetSet: 350000,
        remindersUpdated: { enabled: true },
      },
      budgetAlert: 'Info budget mingguan: Rp280.000 / Rp350.000 (80%).',
    }),
  );

  assert.match(html, /Udah kucatet ya &lt;3 &amp; jangan boros\./);
  assert.match(html, /<b>Tercatat<\/b>/);
  assert.match(html, /<b>soto ayam Rp15\.000<\/b>/);
  assert.match(html, /<b>Diubah<\/b>/);
  assert.match(html, /#99 kopi Rp18\.000/);
  assert.match(html, /<s>#98 es teh Rp5\.000<\/s>/);
  assert.match(html, /Budget mingguan:/);
  assert.match(html, /Sisa minggu ini: Rp190\.000/);
  assert.match(html, /Tabungan: Rp60\.000 \/ Rp120\.000/);
  assert.ok(!/\bkas\b|\bperiode\b/i.test(html));
});

test('buildTurnKeyboard attaches Undo and Potong Tabungan for single cash expense', () => {
  const kb = buildTurnKeyboard(sampleTurn());
  assert.ok(kb);
  const buttons = kb.inline_keyboard.flat();
  assert.equal(buttons.length, 2);
  assert.equal((buttons[0] as { callback_data?: string }).callback_data, 'cb:undo:77');
  assert.equal((buttons[1] as { callback_data?: string }).callback_data, 'cb:kind:101:saving_out');

  const remKb = buildReminderKeyboard('2026-12-30');
  const remButtons = remKb.inline_keyboard.flat();
  assert.equal((remButtons[0] as { callback_data?: string }).callback_data, 'cb:rem:done:2026-12-30');
  assert.equal((remButtons[1] as { callback_data?: string }).callback_data, 'cb:rem:snooze:2026-12-30');
});
