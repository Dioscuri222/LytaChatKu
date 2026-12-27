import type { Row } from './db.ts';
import type { Expense } from './parse.ts';

export type Store = {
  addExpenses(userId: number, batch: number, expenses: Expense[]): Promise<void>;
  undoLast(userId: number): Promise<Row[]>;
  listExpenses(userId: number, from: string, to: string): Promise<Row[]>;
  hasBatch(userId: number, batch: number): Promise<boolean>;
  listRecent(userId: number, limit: number): Promise<Row[]>;
  findExpenses(userId: number, query: string, limit: number): Promise<Row[]>;
  updateExpenseAmount(userId: number, id: number, amount: number): Promise<boolean>;
  deleteExpenseById(userId: number, id: number): Promise<boolean>;
  getSavingsNet(userId: number): Promise<number>;
  getMeta(key: string): Promise<string | null>;
  setMeta(key: string, value: string): Promise<void>;
};

export type D1StatementLike = {
  bind(...values: unknown[]): D1StatementLike;
  run(): Promise<{ meta?: { changes?: number } } | unknown>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  first<T = unknown>(): Promise<T | null>;
};

export type D1Like = {
  prepare(sql: string): D1StatementLike;
  batch(statements: D1StatementLike[]): Promise<unknown[]>;
};

export function d1Store(db: D1Like): Store {
  return {
    async addExpenses(userId, batch, expenses) {
      if (expenses.length === 0) return;
      const stmts = expenses.map((e) =>
        db
          .prepare('INSERT INTO expenses (user_id, batch, item, amount, category, date, kind) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .bind(userId, batch, e.item, e.amount, e.category, e.date, e.kind ?? 'expense'),
      );
      await db.batch(stmts);
    },

    async undoLast(userId) {
      const last = await db
        .prepare('SELECT batch FROM expenses WHERE user_id = ? ORDER BY id DESC LIMIT 1')
        .bind(userId)
        .first<{ batch: number }>();
      if (!last) return [];
      const { results } = await db
        .prepare('DELETE FROM expenses WHERE user_id = ? AND batch = ? RETURNING id, item, amount, category, date, kind')
        .bind(userId, last.batch)
        .all<Row>();
      return results;
    },

    async listExpenses(userId, from, to) {
      const { results } = await db
        .prepare('SELECT id, item, amount, category, date, kind FROM expenses WHERE user_id = ? AND date BETWEEN ? AND ? ORDER BY date, id')
        .bind(userId, from, to)
        .all<Row>();
      return results;
    },

    async hasBatch(userId, batch) {
      const row = await db
        .prepare('SELECT 1 AS ok FROM expenses WHERE user_id = ? AND batch = ? LIMIT 1')
        .bind(userId, batch)
        .first<{ ok: number }>();
      return Boolean(row);
    },

    async listRecent(userId, limit) {
      const { results } = await db
        .prepare('SELECT id, item, amount, category, date, kind FROM expenses WHERE user_id = ? ORDER BY date DESC, id DESC LIMIT ?')
        .bind(userId, limit)
        .all<Row>();
      return results;
    },

    async findExpenses(userId, query, limit) {
      const like = `%${query.trim()}%`;
      const { results } = await db
        .prepare('SELECT id, item, amount, category, date, kind FROM expenses WHERE user_id = ? AND (item LIKE ? OR category LIKE ?) ORDER BY date DESC, id DESC LIMIT ?')
        .bind(userId, like, like, limit)
        .all<Row>();
      return results;
    },

    async updateExpenseAmount(userId, id, amount) {
      const { results } = await db
        .prepare('UPDATE expenses SET amount = ? WHERE user_id = ? AND id = ? RETURNING id')
        .bind(amount, userId, id)
        .all<{ id: number }>();
      return results.length > 0;
    },

    async deleteExpenseById(userId, id) {
      const { results } = await db
        .prepare('DELETE FROM expenses WHERE user_id = ? AND id = ? RETURNING id')
        .bind(userId, id)
        .all<{ id: number }>();
      return results.length > 0;
    },

    async getSavingsNet(userId) {
      const row = await db
        .prepare(
          "SELECT COALESCE(SUM(CASE WHEN kind = 'saving_in' THEN amount WHEN kind = 'saving_out' THEN -amount ELSE 0 END), 0) AS net FROM expenses WHERE user_id = ? AND kind IN ('saving_in', 'saving_out')",
        )
        .bind(userId)
        .first<{ net: number }>();
      return Number(row?.net ?? 0);
    },

    async getMeta(key) {
      const row = await db.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first<{ value: string }>();
      return row ? String(row.value) : null;
    },

    async setMeta(key, value) {
      await db
        .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
        .bind(key, value)
        .run();
    },
  };
}
