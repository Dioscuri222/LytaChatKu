import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Expense } from './parse.ts';

export type Row = Expense & { id: number };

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
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS expenses_user_date ON expenses (user_id, date);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  return db;
}

/** `batch` groups the rows from one chat message, so /undo removes all of them together. */
export function addExpenses(db: DatabaseSync, userId: number, batch: number, expenses: Expense[]): void {
  const insert = db.prepare('INSERT INTO expenses (user_id, batch, item, amount, category, date) VALUES (?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  try {
    for (const e of expenses) insert.run(userId, batch, e.item, e.amount, e.category, e.date);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function undoLast(db: DatabaseSync, userId: number): Row[] {
  const last = db.prepare('SELECT batch FROM expenses WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId);
  if (!last) return [];
  return db
    .prepare('DELETE FROM expenses WHERE user_id = ? AND batch = ? RETURNING id, item, amount, category, date')
    .all(userId, last.batch) as Row[];
}

export function listExpenses(db: DatabaseSync, userId: number, from: string, to: string): Row[] {
  return db
    .prepare('SELECT id, item, amount, category, date FROM expenses WHERE user_id = ? AND date BETWEEN ? AND ? ORDER BY date, id')
    .all(userId, from, to) as Row[];
}

export function hasBatch(db: DatabaseSync, userId: number, batch: number): boolean {
  return Boolean(db.prepare('SELECT 1 FROM expenses WHERE user_id = ? AND batch = ? LIMIT 1').get(userId, batch));
}

export function listRecent(db: DatabaseSync, userId: number, limit: number): Row[] {
  return db
    .prepare('SELECT id, item, amount, category, date FROM expenses WHERE user_id = ? ORDER BY date DESC, id DESC LIMIT ?')
    .all(userId, limit) as Row[];
}

export function getMeta(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? String(row.value) : null;
}

export function setMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function sqliteStore(db: DatabaseSync) {
  return {
    addExpenses: async (userId: number, batch: number, expenses: Expense[]) => addExpenses(db, userId, batch, expenses),
    undoLast: async (userId: number) => undoLast(db, userId),
    listExpenses: async (userId: number, from: string, to: string) => listExpenses(db, userId, from, to),
    hasBatch: async (userId: number, batch: number) => hasBatch(db, userId, batch),
    listRecent: async (userId: number, limit: number) => listRecent(db, userId, limit),
    getMeta: async (key: string) => getMeta(db, key),
    setMeta: async (key: string, value: string) => setMeta(db, key, value),
  };
}
