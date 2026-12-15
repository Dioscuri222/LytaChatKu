import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, addExpenses, undoLast, listExpenses, hasBatch, listRecent, findExpenses, updateExpenseAmount, deleteExpenseById, getMeta, setMeta } from '../src/db.ts';

const USER = 42;

test('addExpenses stores a batch and listExpenses filters by user and date range', () => {
  const db = openDb(':memory:');
  addExpenses(db, USER, 100, [
    { item: 'kopi', amount: 25000, category: 'Minuman', date: '2026-12-15' },
    { item: 'parkir', amount: 5000, category: 'Transportasi', date: '2026-12-15' },
  ]);
  addExpenses(db, USER, 101, [{ item: 'buku', amount: 80000, category: 'Belanja', date: '2026-12-01' }]);
  addExpenses(db, 7, 102, [{ item: 'orang lain', amount: 1, category: 'Lainnya', date: '2026-12-15' }]);

  const rows = listExpenses(db, USER, '2026-12-09', '2026-12-15');
  assert.deepEqual(rows.map((r) => [r.item, r.amount, r.category, r.date]), [
    ['kopi', 25000, 'Minuman', '2026-12-15'],
    ['parkir', 5000, 'Transportasi', '2026-12-15'],
  ]);
});

test('undoLast removes the whole latest batch only, and only for that user', () => {
  const db = openDb(':memory:');
  addExpenses(db, USER, 100, [{ item: 'buku', amount: 80000, category: 'Belanja', date: '2026-12-14' }]);
  addExpenses(db, USER, 101, [
    { item: 'kopi', amount: 25000, category: 'Minuman', date: '2026-12-15' },
    { item: 'parkir', amount: 5000, category: 'Transportasi', date: '2026-12-15' },
  ]);
  addExpenses(db, 7, 999, [{ item: 'orang lain', amount: 1, category: 'Lainnya', date: '2026-12-15' }]);

  assert.deepEqual(undoLast(db, USER).map((r) => r.item), ['kopi', 'parkir']);
  assert.deepEqual(listExpenses(db, USER, '2026-12-01', '2026-12-31').map((r) => r.item), ['buku']);
  assert.equal(listExpenses(db, 7, '2026-12-01', '2026-12-31').length, 1);
  undoLast(db, USER);
  assert.deepEqual(undoLast(db, USER), []);
});

test('meta values round-trip', () => {
  const db = openDb(':memory:');
  assert.equal(getMeta(db, 'weekly_sent'), null);
  setMeta(db, 'weekly_sent', '2026-12-13');
  setMeta(db, 'weekly_sent', '2026-12-20');
  assert.equal(getMeta(db, 'weekly_sent'), '2026-12-20');
});

test('hasBatch and listRecent detect duplicate batches and return latest items', () => {
  const db = openDb(':memory:');
  assert.equal(hasBatch(db, USER, 55), false);
  addExpenses(db, USER, 55, [{ item: 'kopi', amount: 25000, category: 'Minuman', date: '2026-12-01' }]);
  addExpenses(db, USER, 56, [{ item: 'bakso', amount: 20000, category: 'Makanan', date: '2026-12-15' }]);
  assert.equal(hasBatch(db, USER, 55), true);
  assert.equal(hasBatch(db, 7, 55), false);
  assert.deepEqual(listRecent(db, USER, 1).map((r) => r.item), ['bakso']);
});

test('findExpenses, updateExpenseAmount and deleteExpenseById scope to user', () => {
  const db = openDb(':memory:');
  addExpenses(db, USER, 1, [
    { item: 'Kopi Susu', amount: 25000, category: 'Minuman', date: '2026-12-15' },
    { item: 'Pemasukan', amount: 100000, category: 'Lainnya', date: '2026-12-15', kind: 'income' },
  ]);
  addExpenses(db, 7, 2, [{ item: 'Kopi Lain', amount: 15000, category: 'Minuman', date: '2026-12-15' }]);

  const found = findExpenses(db, USER, 'kopi', 10);
  assert.equal(found.length, 1);
  assert.equal(updateExpenseAmount(db, USER, found[0].id, 30000), true);
  assert.equal(updateExpenseAmount(db, 7, found[0].id, 1), false);
  assert.equal(findExpenses(db, USER, 'kopi', 10)[0].amount, 30000);
  assert.equal(deleteExpenseById(db, USER, found[0].id), true);
  assert.equal(findExpenses(db, USER, 'kopi', 10).length, 0);
});
