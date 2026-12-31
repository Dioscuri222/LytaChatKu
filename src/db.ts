import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Category, EntryKind, Expense } from './parse.ts';

export type Row = Omit<Expense, 'kind'> & { id: number; kind?: EntryKind };
export type ExpensePatch = {
  item?: string;
  amount?: number;
  category?: Category;
  date?: string;
  kind?: EntryKind;
};

export type LogEntry = {
  userId: number;
  source: string;
  userText: string;
  aiReply: string;
  intent: string;
  appliedJson: string;
  statsJson: string;
  aiMeta?: string;
};

export type LogRow = {
  id: number;
  source: string;
  user_text: string;
  ai_reply: string;
  intent: string;
  applied_json: string;
  stats_json: string;
  ai_meta: string;
  created_at: string;
};

const MAX_CHAT_LOGS = 200;

export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      batch INTEGER NOT NULL,
      item TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK (amount > 0),
      category TEXT NOT NULL,
      date TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'expense',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS expenses_user_date ON expenses (user_id, date);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chat_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      source TEXT NOT NULL,
      user_text TEXT NOT NULL,
      ai_reply TEXT NOT NULL,
      intent TEXT NOT NULL,
      applied_json TEXT NOT NULL,
      stats_json TEXT NOT NULL,
      ai_meta TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS chat_logs_user_id ON chat_logs (user_id, id DESC);
  `);
  try {
    db.exec("ALTER TABLE expenses ADD COLUMN kind TEXT NOT NULL DEFAULT 'expense'");
  } catch {
    // Column already exists on migrated DBs.
  }
  return db;
}

/** `batch` groups the rows from one chat message, so /undo removes all of them together. */
export function addExpenses(db: DatabaseSync, userId: number, batch: number, expenses: Expense[]): void {
  addExpensesReturning(db, userId, batch, expenses);
}

export function addExpensesReturning(db: DatabaseSync, userId: number, batch: number, expenses: Expense[]): Row[] {
  if (expenses.length === 0) return [];
  const insert = db.prepare(
    'INSERT INTO expenses (user_id, batch, item, amount, category, date, kind) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id, item, amount, category, date, kind',
  );
  const inserted: Row[] = [];
  db.exec('BEGIN');
  try {
    for (const e of expenses) {
      const row = insert.get(userId, batch, e.item, e.amount, e.category, e.date, e.kind ?? 'expense') as Row | undefined;
      if (row) inserted.push(row);
    }
    db.exec('COMMIT');
    return inserted;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function deleteBatch(db: DatabaseSync, userId: number, batch: number): Row[] {
  return db
    .prepare('DELETE FROM expenses WHERE user_id = ? AND batch = ? RETURNING id, item, amount, category, date, kind')
    .all(userId, batch) as Row[];
}

export function getExpenseById(db: DatabaseSync, userId: number, id: number): Row | null {
  const row = db
    .prepare('SELECT id, item, amount, category, date, kind FROM expenses WHERE user_id = ? AND id = ? LIMIT 1')
    .get(userId, id) as Row | undefined;
  return row ?? null;
}

export function updateExpense(db: DatabaseSync, userId: number, id: number, patch: ExpensePatch): Row | null {
  const sets: string[] = [];
  const values: (string | number)[] = [];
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
  if (sets.length === 0) return getExpenseById(db, userId, id);
  const row = db
    .prepare(`UPDATE expenses SET ${sets.join(', ')} WHERE user_id = ? AND id = ? RETURNING id, item, amount, category, date, kind`)
    .get(...values, userId, id) as Row | undefined;
  return row ?? null;
}

export function undoLast(db: DatabaseSync, userId: number): Row[] {
  const last = db.prepare('SELECT batch FROM expenses WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId);
  if (!last) return [];
  return db
    .prepare('DELETE FROM expenses WHERE user_id = ? AND batch = ? RETURNING id, item, amount, category, date, kind')
    .all(userId, last.batch) as Row[];
}

export function listExpenses(db: DatabaseSync, userId: number, from: string, to: string): Row[] {
  return db
    .prepare('SELECT id, item, amount, category, date, kind FROM expenses WHERE user_id = ? AND date BETWEEN ? AND ? ORDER BY date, id')
    .all(userId, from, to) as Row[];
}

export function hasBatch(db: DatabaseSync, userId: number, batch: number): boolean {
  return Boolean(db.prepare('SELECT 1 FROM expenses WHERE user_id = ? AND batch = ? LIMIT 1').get(userId, batch));
}

export function listRecent(db: DatabaseSync, userId: number, limit: number): Row[] {
  return db
    .prepare('SELECT id, item, amount, category, date, kind FROM expenses WHERE user_id = ? ORDER BY date DESC, id DESC LIMIT ?')
    .all(userId, limit) as Row[];
}

export function findExpenses(db: DatabaseSync, userId: number, query: string, limit: number): Row[] {
  const like = `%${query.trim()}%`;
  return db
    .prepare('SELECT id, item, amount, category, date, kind FROM expenses WHERE user_id = ? AND (item LIKE ? OR category LIKE ?) ORDER BY date DESC, id DESC LIMIT ?')
    .all(userId, like, like, limit) as Row[];
}

export function updateExpenseAmount(db: DatabaseSync, userId: number, id: number, amount: number): boolean {
  const res = db.prepare('UPDATE expenses SET amount = ? WHERE user_id = ? AND id = ?').run(amount, userId, id);
  return Number(res.changes ?? 0) > 0;
}

export function deleteExpenseById(db: DatabaseSync, userId: number, id: number): boolean {
  const res = db.prepare('DELETE FROM expenses WHERE user_id = ? AND id = ?').run(userId, id);
  return Number(res.changes ?? 0) > 0;
}

export function getSavingsNet(db: DatabaseSync, userId: number): number {
  const row = db
    .prepare(
      "SELECT COALESCE(SUM(CASE WHEN kind = 'saving_in' THEN amount WHEN kind = 'saving_out' THEN -amount ELSE 0 END), 0) AS net FROM expenses WHERE user_id = ? AND kind IN ('saving_in', 'saving_out')",
    )
    .get(userId);
  return Number(row?.net ?? 0);
}

export function getMeta(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? String(row.value) : null;
}

export function setMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function appendLog(db: DatabaseSync, entry: LogEntry): void {
  db.prepare(
    'INSERT INTO chat_logs (user_id, source, user_text, ai_reply, intent, applied_json, stats_json, ai_meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    entry.userId,
    entry.source.slice(0, 32),
    entry.userText.slice(0, 500),
    entry.aiReply.slice(0, 800),
    entry.intent.slice(0, 32),
    entry.appliedJson.slice(0, 1500),
    entry.statsJson.slice(0, 500),
    (entry.aiMeta ?? '').slice(0, 200),
  );
  db.prepare(
    'DELETE FROM chat_logs WHERE user_id = ? AND id NOT IN (SELECT id FROM chat_logs WHERE user_id = ? ORDER BY id DESC LIMIT ?)',
  ).run(entry.userId, entry.userId, MAX_CHAT_LOGS);
}

export function listLogs(db: DatabaseSync, userId: number, limit = 20): LogRow[] {
  return db
    .prepare(
      'SELECT id, source, user_text, ai_reply, intent, applied_json, stats_json, ai_meta, created_at FROM chat_logs WHERE user_id = ? ORDER BY id DESC LIMIT ?',
    )
    .all(userId, limit) as LogRow[];
}

export function sqliteStore(db: DatabaseSync) {
  return {
    addExpenses: async (userId: number, batch: number, expenses: Expense[]) => addExpenses(db, userId, batch, expenses),
    addExpensesReturning: async (userId: number, batch: number, expenses: Expense[]) =>
      addExpensesReturning(db, userId, batch, expenses),
    undoLast: async (userId: number) => undoLast(db, userId),
    deleteBatch: async (userId: number, batch: number) => deleteBatch(db, userId, batch),
    listExpenses: async (userId: number, from: string, to: string) => listExpenses(db, userId, from, to),
    hasBatch: async (userId: number, batch: number) => hasBatch(db, userId, batch),
    listRecent: async (userId: number, limit: number) => listRecent(db, userId, limit),
    findExpenses: async (userId: number, query: string, limit: number) => findExpenses(db, userId, query, limit),
    getExpenseById: async (userId: number, id: number) => getExpenseById(db, userId, id),
    updateExpense: async (userId: number, id: number, patch: ExpensePatch) => updateExpense(db, userId, id, patch),
    updateExpenseAmount: async (userId: number, id: number, amount: number) => updateExpenseAmount(db, userId, id, amount),
    deleteExpenseById: async (userId: number, id: number) => deleteExpenseById(db, userId, id),
    getSavingsNet: async (userId: number) => getSavingsNet(db, userId),
    getMeta: async (key: string) => getMeta(db, key),
    setMeta: async (key: string, value: string) => setMeta(db, key, value),
    appendLog: async (entry: LogEntry) => appendLog(db, entry),
    listLogs: async (userId: number, limit = 20) => listLogs(db, userId, limit),
  };
}
