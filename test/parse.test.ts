import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseAmount, extractJson, normalizeAiResult, pickFreeModels, firstValid, loadPersonaPrompt, tryFastExpense } from '../src/parse.ts';

test('parseAmount understands Indonesian shorthand', () => {
  assert.equal(parseAmount('25rb'), 25000);
  assert.equal(parseAmount('25 ribu'), 25000);
  assert.equal(parseAmount('5k'), 5000);
  assert.equal(parseAmount('2.5k'), 2500);
  assert.equal(parseAmount('1.5jt'), 1500000);
  assert.equal(parseAmount('1,5 juta'), 1500000);
  assert.equal(parseAmount('Rp 25.000'), 25000);
  assert.equal(parseAmount('25,000'), 25000);
  assert.equal(parseAmount('15000'), 15000);
  assert.equal(parseAmount(12000), 12000);
});

test('parseAmount rejects junk, zero and negatives', () => {
  for (const bad of ['', 'abc', '0', '-5000', -5000, 0, NaN, null, undefined, {}, '25rbx']) {
    assert.equal(parseAmount(bad), null, `expected null for ${String(bad)}`);
  }
});

test('extractJson tolerates code fences and chatter around the object', () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Sure! {"a":2} hope it helps'), { a: 2 });
  assert.equal(extractJson('no json here'), null);
  assert.equal(extractJson('{broken'), null);
});

const TODAY = '2026-12-15';

test('normalizeAiResult cleans a valid expense result', () => {
  const r = normalizeAiResult({
    intent: 'expense',
    reply: ' Oke, dicatat. ',
    expenses: [
      { item: 'kopi', amount: '25rb', category: 'Minuman', date: '2026-12-14' },
      { item: 'parkir', amount: 5000, category: 'Aneh', date: 'kemarin' },
    ],
  }, TODAY);
  assert.deepEqual(r, {
    intent: 'expense',
    reply: 'Oke, dicatat.',
    expenses: [
      { item: 'kopi', amount: 25000, category: 'Minuman', date: '2026-12-14', kind: 'expense' },
      { item: 'parkir', amount: 5000, category: 'Lainnya', date: TODAY, kind: 'expense' },
    ],
  });
});

test('normalizeAiResult rejects the whole result when any amount is invalid', () => {
  const r = normalizeAiResult({ intent: 'expense', reply: 'ok', expenses: [{ item: 'kopi', amount: 'banyak', category: 'Minuman', date: TODAY }] }, TODAY);
  assert.equal(r, null);
});

test('normalizeAiResult rejects missing reply and future dates fall back to today', () => {
  assert.equal(normalizeAiResult({ intent: 'chat', expenses: [] }, TODAY), null);
  const r = normalizeAiResult({ intent: 'expense', reply: 'ok', expenses: [{ item: 'bensin', amount: 20000, category: 'Transportasi', date: '2027-01-01' }] }, TODAY);
  assert.equal(r?.expenses[0].date, TODAY);
});

test('normalizeAiResult downgrades expense intent without expenses to chat', () => {
  const r = normalizeAiResult({ intent: 'expense', reply: 'hm?', expenses: [] }, TODAY);
  assert.equal(r?.intent, 'chat');
  assert.equal(normalizeAiResult({ intent: 'weird', reply: 'x' }, TODAY)?.intent, 'chat');
  assert.equal(normalizeAiResult({ intent: 'report', reply: 'nih' }, TODAY)?.intent, 'report');
});

test('normalizeAiResult keeps valid reportRange and ignores invalid ones', () => {
  const valid = normalizeAiResult({ intent: 'report', reply: 'nih', reportRange: { from: '2026-12-01', to: '2026-12-15' } }, TODAY);
  assert.deepEqual(valid?.reportRange, { from: '2026-12-01', to: '2026-12-15' });
  const swapped = normalizeAiResult({ intent: 'report', reply: 'nih', reportRange: { from: '2026-12-15', to: '2026-12-01' } }, TODAY);
  assert.equal(swapped?.reportRange, undefined);
});

test('normalizeAiResult extracts up to 3 trimmed newMemories', () => {
  const r = normalizeAiResult({ intent: 'chat', reply: 'ok', newMemories: ['  Lagi di Jogja  ', '', 'Suka matcha', 'A', 'B'] }, TODAY);
  assert.deepEqual(r?.newMemories, ['Lagi di Jogja', 'Suka matcha', 'A']);
});

test('tryFastExpense parses single obvious expense without AI and skips complex text', () => {
  assert.deepEqual(tryFastExpense('kopi 25rb', TODAY), { item: 'kopi', amount: 25000, category: 'Minuman', date: TODAY });
  assert.deepEqual(tryFastExpense('15k makan siang', TODAY), { item: 'makan siang', amount: 15000, category: 'Makanan', date: TODAY });
  assert.equal(tryFastExpense('beli kopi 25rb dan parkir 5rb', TODAY), null);
  assert.equal(tryFastExpense('kemarin kopi 25rb', TODAY), null);
});

test('pickFreeModels keeps only :free ids and shuffles them', () => {
  const models = [{ id: 'a/x:free' }, { id: 'b/y' }, { id: 'c/z:free' }, { id: 'd/w:free' }];
  const picked = pickFreeModels(models, 2, () => 0);
  assert.equal(picked.length, 2);
  assert.ok(picked.every((id) => id.endsWith(':free')));
  assert.deepEqual(new Set(pickFreeModels(models, 10)), new Set(['a/x:free', 'c/z:free', 'd/w:free']));
});

test('firstValid falls through failing and invalid providers', async () => {
  const calls: string[] = [];
  const result = await firstValid([
    { name: 'gemini', run: async () => { calls.push('gemini'); throw new Error('429'); } },
    { name: 'free-1', run: async () => { calls.push('free-1'); return 'not json'; } },
    { name: 'free-2', run: async () => { calls.push('free-2'); return '{"intent":"chat","reply":"hai"}'; } },
    { name: 'free-3', run: async () => { calls.push('free-3'); return '{"intent":"chat","reply":"late"}'; } },
  ], TODAY);
  assert.deepEqual(calls, ['gemini', 'free-1', 'free-2']);
  assert.equal(result?.reply, 'hai');
});

test('firstValid returns null when every provider fails', async () => {
  const result = await firstValid([{ name: 'x', run: async () => { throw new Error('down'); } }], TODAY);
  assert.equal(result, null);
});

test('loadPersonaPrompt pulls the ready-to-use prompt out of PERSONA.md', () => {
  const prompt = loadPersonaPrompt(readFileSync(new URL('../PERSONA.md', import.meta.url), 'utf8'));
  assert.match(prompt, /^Kamu adalah Sakurai Mika/);
  assert.match(prompt, /You Holy Big Fat Ass/);
  assert.throws(() => loadPersonaPrompt('# no prompt here'));
});
