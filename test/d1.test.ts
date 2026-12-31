import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.ts';
import { d1Store, type D1Like } from '../src/d1.ts';

/** Minimal in-memory D1 mock backed by node:sqlite so SQL queries are tested for real. */
function fakeD1(): D1Like {
  const db = openDb(':memory:');
  const wrap = (sql: string, args: unknown[] = []) => ({
    bind: (...next: unknown[]) => wrap(sql, next),
    run: async () => {
      db.prepare(sql).run(...(args as never[]));
      return {};
    },
    all: async <T>() => ({ results: db.prepare(sql).all(...(args as never[])) as T[] }),
    first: async <T>() => (db.prepare(sql).get(...(args as never[])) as T | undefined) ?? null,
    _sql: sql,
    _args: args,
  });
  return {
    prepare: (sql: string) => wrap(sql),
    batch: async (stmts: unknown[]) => {
      db.exec('BEGIN');
      try {
        for (const s of stmts as { _sql: string; _args: unknown[] }[]) {
          db.prepare(s._sql).run(...(s._args as never[]));
        }
        db.exec('COMMIT');
        return [];
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

test('d1Store adds, lists, undoes batches and stores meta', async () => {
  const store = d1Store(fakeD1());
  assert.equal(await store.hasBatch(42, 10), false);
  await store.addExpenses(42, 10, [
    { item: 'kopi', amount: 25000, category: 'Minuman', date: '2026-12-15' },
    { item: 'parkir', amount: 5000, category: 'Transportasi', date: '2026-12-15' },
  ]);
  assert.equal(await store.hasBatch(42, 10), true);
  await store.addExpenses(42, 11, [{ item: 'bakso', amount: 20000, category: 'Makanan', date: '2026-12-15' }]);

  const rows = await store.listExpenses(42, '2026-12-09', '2026-12-15');
  assert.equal(rows.length, 3);
  assert.deepEqual((await store.listRecent(42, 2)).map((r) => r.item), ['bakso', 'parkir']);

  const removed = await store.undoLast(42);
  assert.deepEqual(removed.map((r) => r.item), ['bakso']);
  assert.equal((await store.listExpenses(42, '2026-12-09', '2026-12-15')).length, 2);

  assert.equal(await store.getMeta('weekly_sent'), null);
  await store.setMeta('weekly_sent', '2026-12-20');
  assert.equal(await store.getMeta('weekly_sent'), '2026-12-20');

  const inserted = await store.addExpensesReturning(42, 12, [{ item: 'meja', amount: 145000, category: 'Belanja', date: '2026-12-15' }]);
  assert.equal(inserted.length, 1);
  const updated = await store.updateExpense(42, inserted[0].id, { amount: 140000, kind: 'saving_out' });
  assert.equal(updated?.amount, 140000);
  assert.equal(updated?.kind, 'saving_out');
  assert.equal((await store.getExpenseById(42, inserted[0].id))?.amount, 140000);

  const deletedBatch = await store.deleteBatch(42, 12);
  assert.equal(deletedBatch.length, 1);
  assert.equal(await store.getExpenseById(42, inserted[0].id), null);

  await store.appendLog({
    userId: 42,
    source: 'chat',
    userText: 'kopi 18rb',
    aiReply: 'Udah kucatet.',
    intent: 'expense',
    appliedJson: '{"added":[{"id":1}]}',
    statsJson: '{"cashRemaining":100000}',
  });
  const logs = await store.listLogs(42, 5);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].user_text, 'kopi 18rb');
  assert.equal(logs[0].intent, 'expense');
});
