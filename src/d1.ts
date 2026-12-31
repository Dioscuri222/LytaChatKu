import type { ExpensePatch, LogEntry, LogRow, Row } from './db.ts';
import type { Expense } from './parse.ts';

const MAX_CHAT_LOGS = 200;

export type Store = {
  addExpenses(userId: number, batch: number, expenses: Expense[]): Promise<void>;
  addExpensesReturning(userId: number, batch: number, expenses: Expense[]): Promise<Row[]>;
  undoLast(userId: number): Promise<Row[]>;
  deleteBatch(userId: number, batch: number): Promise<Row[]>;
  listExpenses(userId: number, from: string, to: string): Promise<Row[]>;
  hasBatch(userId: number, batch: number): Promise<boolean>;
  listRecent(userId: number, limit: number): Promise<Row[]>;
  findExpenses(userId: number, query: string, limit: number): Promise<Row[]>;
  getExpenseById(userId: number, id: number): Promise<Row | null>;
  updateExpense(userId: number, id: number, patch: ExpensePatch): Promise<Row | null>;
  updateExpenseAmount(userId: number, id: number, amount: number): Promise<boolean>;
  deleteExpenseById(userId: number, id: number): Promise<boolean>;
  getSavingsNet(userId: number): Promise<number>;
  getMeta(key: string): Promise<string | null>;
  setMeta(key: string, value: string): Promise<void>;
  appendLog(entry: LogEntry): Promise<void>;
  listLogs(userId: number, limit?: number): Promise<LogRow[]>;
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

    async addExpensesReturning(userId, batch, expenses) {
      if (expenses.length === 0) return [];
      const stmts = expenses.map((e) =>
        db
          .prepare(
            'INSERT INTO expenses (user_id, batch, item, amount, category, date, kind) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id, item, amount, category, date, kind',
          )
          .bind(userId, batch, e.item, e.amount, e.category, e.date, e.kind ?? 'expense'),
      );
      const batchRes = (await db.batch(stmts)) as { results?: Row[] }[];
      const rows: Row[] = [];
      for (const r of batchRes) {
        if (Array.isArray(r?.results)) rows.push(...r.results);
      }
      if (rows.length > 0) return rows;
      const { results } = await db
        .prepare('SELECT id, item, amount, category, date, kind FROM expenses WHERE user_id = ? AND batch = ? ORDER BY id')
        .bind(userId, batch)
        .all<Row>();
      return results;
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

    async deleteBatch(userId, batch) {
      const { results } = await db
        .prepare('DELETE FROM expenses WHERE user_id = ? AND batch = ? RETURNING id, item, amount, category, date, kind')
        .bind(userId, batch)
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

    async getExpenseById(userId, id) {
      const row = await db
        .prepare('SELECT id, item, amount, category, date, kind FROM expenses WHERE user_id = ? AND id = ? LIMIT 1')
        .bind(userId, id)
        .first<Row>();
      return row ?? null;
    },

    async updateExpense(userId, id, patch) {
      const sets: string[] = [];
      const values: unknown[] = [];
      if (patch.item !== undefined) {
        sets.push('item = ?');
        values.push(patch.item);
      }
      if (patch.amount !== undefined) {
        sets.push('amount = ?');
        values.push(patch.amount);
      }
      if (patch.category !== undefined) {
        sets.push('category = ?');
        values.push(patch.category);
      }
      if (patch.date !== undefined) {
        sets.push('date = ?');
        values.push(patch.date);
      }
      if (patch.kind !== undefined) {
        sets.push('kind = ?');
        values.push(patch.kind);
      }
      if (sets.length === 0) return this.getExpenseById(userId, id);
      const { results } = await db
        .prepare(`UPDATE expenses SET ${sets.join(', ')} WHERE user_id = ? AND id = ? RETURNING id, item, amount, category, date, kind`)
        .bind(...values, userId, id)
        .all<Row>();
      return results[0] ?? null;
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

    async appendLog(entry) {
      await db.batch([
        db
          .prepare(
            'INSERT INTO chat_logs (user_id, source, user_text, ai_reply, intent, applied_json, stats_json, ai_meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .bind(
            entry.userId,
            entry.source.slice(0, 32),
            entry.userText.slice(0, 500),
            entry.aiReply.slice(0, 800),
            entry.intent.slice(0, 32),
            entry.appliedJson.slice(0, 1500),
            entry.statsJson.slice(0, 500),
            (entry.aiMeta ?? '').slice(0, 200),
          ),
        db
          .prepare(
            'DELETE FROM chat_logs WHERE user_id = ? AND id NOT IN (SELECT id FROM chat_logs WHERE user_id = ? ORDER BY id DESC LIMIT ?)',
          )
          .bind(entry.userId, entry.userId, MAX_CHAT_LOGS),
      ]);
    },

    async listLogs(userId, limit = 20) {
      const { results } = await db
        .prepare(
          'SELECT id, source, user_text, ai_reply, intent, applied_json, stats_json, ai_meta, created_at FROM chat_logs WHERE user_id = ? ORDER BY id DESC LIMIT ?',
        )
        .bind(userId, limit)
        .all<LogRow>();
      return results;
    },
  };
}
