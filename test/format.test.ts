import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentTurnResult } from '../src/agent.ts';
import { escapeHtml, formatAgentReplyHtml } from '../src/format.ts';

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

test('formatAgentReplyHtml attaches official D1 snapshot on balance/savings chat questions, not casual chat', () => {
  const chatTurn = sampleTurn({
    intent: 'chat',
    reply: 'Sisa uangmu lagi tipis.',
    applied: { added: [], edited: [], deleted: [] },
    stats: {
      income: 420000,
      cashExpense: 261500,
      savingIn: 99000,
      savingOut: 0,
      cashRemaining: 59500,
      savingsNet: 14000,
      savingTarget: 120000,
    },
  });
  const qHtml = formatAgentReplyHtml(chatTurn, 'Wait uang ku sekarang berapa dan tabungan?');
  assert.match(qHtml, /Sisa minggu ini: Rp59\.500/);
  assert.match(qHtml, /Saldo tabungan: Rp14\.000/);

  const casualHtml = formatAgentReplyHtml(chatTurn, 'halo lyta lagi apa');
  assert.ok(!casualHtml.includes('Sisa minggu ini:'));
});
