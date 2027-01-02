import { analyzeMessage, type ChatTurn, type ImageInput } from './ai.ts';
import type { Store } from './d1.ts';
import type { LogEntry, Row } from './db.ts';
import { isStableMemory, type DateRange, type EntryKind } from './parse.ts';
import { rupiah, summarize, weekText } from './report.ts';
import { weekStartMonday, wibDate, wibTime } from './time.ts';

export const WEEKLY_INCOME = 500_000;
export const SAVING_TARGET = 120_000;

const MAX_HISTORY_TURNS = 4;
const MAX_MEMORIES = 15;
const HISTORY_TEXT_MAX = 180;

export type WeekStats = {
  income: number;
  cashExpense: number;
  savingIn: number;
  savingOut: number;
  cashRemaining: number;
};

export type AppliedChanges = {
  added: Row[];
  edited: Row[];
  deleted: Row[];
  budgetSet?: number;
  remindersUpdated?: { enabled?: boolean; snoozeDate?: string };
};

export type AgentTurnResult = {
  ok: boolean;
  intent: 'expense' | 'report' | 'chat';
  reply: string;
  reportRange?: DateRange;
  batchId: number;
  today: string;
  weekFrom: string;
  applied: AppliedChanges;
  budgetAlert: string;
  stats: WeekStats & { savingsNet: number; savingTarget: number };
};

export type AgentDeps = {
  store: Store;
  userId: number;
  personaPrompt: string;
  geminiApiKey?: string;
  geminiModel?: string;
  openrouterApiKey?: string;
  analyze?: typeof analyzeMessage;
};

export function kindPrefix(kind: EntryKind | undefined): string {
  switch (kind) {
    case 'income':
      return '+';
    case 'saving_in':
      return '[Ke Tabungan] ';
    case 'saving_out':
      return '[Dari Tabungan] ';
    default:
      return '';
  }
}

export function computeWeekStats(rows: { amount: number; kind?: EntryKind }[]): WeekStats {
  let income = 0;
  let cashExpense = 0;
  let savingIn = 0;
  let savingOut = 0;
  for (const r of rows) {
    if (r.kind === 'income') income += r.amount;
    else if (r.kind === 'saving_in') savingIn += r.amount;
    else if (r.kind === 'saving_out') savingOut += r.amount;
    else cashExpense += r.amount;
  }
  return {
    income,
    cashExpense,
    savingIn,
    savingOut,
    cashRemaining: income - cashExpense - savingIn,
  };
}

export function buildFinanceSummary(
  stats: WeekStats,
  savingsNet: number,
  weekFrom: string,
  today: string,
): string {
  const dayOfWeek = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0=Sun..6=Sat
  const daysLeftToSunday = dayOfWeek === 0 ? 0 : 7 - dayOfWeek;
  const savingTargetRemaining = Math.max(0, SAVING_TARGET - stats.savingIn);
  return [
    `- Rentang: ${weekFrom} s.d. ${today} (reset Senin = Rp0; sisa ${daysLeftToSunday} hari menuju Minggu)`,
    `- Pemasukan minggu ini: ${rupiah(stats.income)} (acuan: ${rupiah(WEEKLY_INCOME)})`,
    `- Pengeluaran minggu ini: ${rupiah(stats.cashExpense)}`,
    `- Tabungan minggu ini: ${rupiah(stats.savingIn)} / ${rupiah(SAVING_TARGET)} (kurang ${rupiah(savingTargetRemaining)})`,
    `- Potong tabungan minggu ini: ${rupiah(stats.savingOut)} | Saldo tabungan bersih: ${rupiah(savingsNet)}`,
    `- Sisa uang minggu ini: ${rupiah(stats.cashRemaining)}`,
  ].join('\n');
}

function formatTodayItemsWithIds(rows: Row[], today: string): string {
  if (rows.length === 0) return `Belum ada catatan hari ini (${today}).`;
  const spent = rows.filter((r) => !r.kind || r.kind === 'expense').reduce((s, r) => s + r.amount, 0);
  const lines = rows.map((r) => `- #${r.id} ${kindPrefix(r.kind)}${r.item} ${rupiah(r.amount)} (${r.category})`);
  return [`Total hari ini (${today}): ${rupiah(spent)}`, ...lines].join('\n');
}

async function loadStringList(store: Store, key: string, max: number): Promise<string[]> {
  try {
    const raw = await store.getMeta(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(-max) : [];
  } catch {
    return [];
  }
}

async function saveMemories(
  store: Store,
  userId: number,
  prev: string[],
  incoming: string[],
  forget: string[] = [],
): Promise<void> {
  const validIncoming = incoming.filter(isStableMemory);
  if (validIncoming.length === 0 && forget.length === 0) return;
  const forgetLower = forget.map((f) => f.toLowerCase()).filter(Boolean);
  const merged = prev.filter((m) => !forgetLower.some((kw) => m.toLowerCase().includes(kw)));
  for (const fact of validIncoming) {
    if (!merged.some((m) => m.toLowerCase() === fact.toLowerCase())) merged.push(fact);
  }
  await store.setMeta(`memories_${userId}`, JSON.stringify(merged.slice(-MAX_MEMORIES)));
}

async function loadHistory(store: Store, userId: number): Promise<ChatTurn[]> {
  try {
    const raw = await store.getMeta(`history_${userId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-MAX_HISTORY_TURNS) : [];
  } catch {
    return [];
  }
}

async function saveHistory(store: Store, userId: number, prev: ChatTurn[], userText: string, reply: string): Promise<void> {
  const next = [
    ...prev,
    { role: 'user' as const, text: userText.slice(0, HISTORY_TEXT_MAX) },
    { role: 'assistant' as const, text: reply.slice(0, HISTORY_TEXT_MAX) },
  ];
  await store.setMeta(`history_${userId}`, JSON.stringify(next.slice(-MAX_HISTORY_TURNS)));
}

export async function computeBudgetAlert(store: Store, userId: number, weekRows: Row[], weekFrom: string, today: string): Promise<string> {
  const budget = Number((await store.getMeta(`weekly_budget_${userId}`)) ?? '0');
  if (!Number.isFinite(budget) || budget <= 0) return '';
  const total = summarize(weekRows, weekFrom, today).total;
  const pct = Math.round((total / budget) * 100);
  if (total >= budget) return `Peringatan budget mingguan: ${rupiah(total)} / ${rupiah(budget)} (${pct}%).`;
  if (total >= budget * 0.8) return `Info budget mingguan: ${rupiah(total)} / ${rupiah(budget)} (${pct}%).`;
  return '';
}

export async function safeLog(store: Store, entry: LogEntry): Promise<void> {
  try {
    await store.appendLog(entry);
  } catch (err) {
    console.warn('[log]', (err as Error).message);
  }
}

export async function runAgentTurn(
  deps: AgentDeps,
  input: { userText: string; batchId: number; image?: ImageInput; now?: Date },
): Promise<AgentTurnResult | null> {
  const now = input.now ?? new Date();
  const today = wibDate(now);
  const nowTime = wibTime(now);
  const weekFrom = weekStartMonday(today);
  const analyze = deps.analyze ?? analyzeMessage;

  const [weekRows, recentRows, savingsNet, history, memories] = await Promise.all([
    deps.store.listExpenses(deps.userId, weekFrom, today),
    deps.store.listRecent(deps.userId, 10),
    deps.store.getSavingsNet(deps.userId),
    loadHistory(deps.store, deps.userId),
    loadStringList(deps.store, `memories_${deps.userId}`, MAX_MEMORIES),
  ]);

  const todayRows = weekRows.filter((r) => r.date === today);
  const weekSummary = weekText(summarize(weekRows, weekFrom, today));
  const todayItems = formatTodayItemsWithIds(todayRows, today);
  const initialStats = computeWeekStats(weekRows);
  const financeSummary = buildFinanceSummary(initialStats, savingsNet, weekFrom, today);
  const recentItems = recentRows
    .filter((r) => r.date !== today)
    .map((r) => `- #${r.id} ${r.date}: ${kindPrefix(r.kind)}${r.item} ${rupiah(r.amount)} (${r.category})`)
    .join('\n');

  const aiStartedAt = Date.now();
  const result = await analyze({
    personaPrompt: deps.personaPrompt,
    userText: input.userText,
    today,
    nowTime,
    weekSummary,
    todayItems,
    financeSummary,
    recentItems,
    memories,
    history,
    image: input.image,
    geminiApiKey: deps.geminiApiKey,
    geminiModel: deps.geminiModel,
    openrouterApiKey: deps.openrouterApiKey,
  });
  const aiElapsedMs = Date.now() - aiStartedAt;

  if (!result) {
    await safeLog(deps.store, {
      userId: deps.userId,
      source: input.image ? 'photo' : 'chat',
      userText: input.userText,
      aiReply: '[AI unavailable]',
      intent: 'error',
      appliedJson: '{}',
      statsJson: JSON.stringify({ ...initialStats, savingsNet }),
      aiMeta: `null_result ${aiElapsedMs}ms`,
    });
    return null;
  }

  await Promise.all([
    saveHistory(deps.store, deps.userId, history, input.userText, result.reply),
    saveMemories(deps.store, deps.userId, memories, result.newMemories ?? [], result.forgetMemories ?? []),
  ]);

  const applied: AppliedChanges = { added: [], edited: [], deleted: [] };
  const allowedIds = new Set<number>([...weekRows, ...recentRows].map((r) => r.id));

  if (result.intent === 'expense' && result.expenses.length > 0) {
    applied.added = await deps.store.addExpensesReturning(deps.userId, input.batchId, result.expenses);
    for (const r of applied.added) allowedIds.add(r.id);
  }

  for (const action of result.actions ?? []) {
    if (action.type === 'edit_expense') {
      if (!allowedIds.has(action.id)) continue;
      const updated = await deps.store.updateExpense(deps.userId, action.id, {
        ...(action.item !== undefined ? { item: action.item } : {}),
        ...(action.amount !== undefined ? { amount: action.amount } : {}),
        ...(action.category !== undefined ? { category: action.category } : {}),
        ...(action.date !== undefined ? { date: action.date } : {}),
        ...(action.kind !== undefined ? { kind: action.kind } : {}),
      });
      if (updated) applied.edited.push(updated);
    } else if (action.type === 'delete_expense') {
      if (!allowedIds.has(action.id)) continue;
      const existing = await deps.store.getExpenseById(deps.userId, action.id);
      if (existing && (await deps.store.deleteExpenseById(deps.userId, action.id))) {
        applied.deleted.push(existing);
      }
    } else if (action.type === 'set_budget') {
      await deps.store.setMeta(`weekly_budget_${deps.userId}`, String(action.amount));
      applied.budgetSet = action.amount;
    } else if (action.type === 'set_reminders') {
      if (action.enabled !== undefined) {
        await deps.store.setMeta(`reminders_enabled_${deps.userId}`, action.enabled ? '1' : '0');
      }
      if (action.snoozeDate !== undefined) {
        await deps.store.setMeta(`reminders_snooze_${deps.userId}`, action.snoozeDate);
      }
      applied.remindersUpdated = {
        ...(action.enabled !== undefined ? { enabled: action.enabled } : {}),
        ...(action.snoozeDate !== undefined ? { snoozeDate: action.snoozeDate } : {}),
      };
    }
  }

  const mutatedExpenses = applied.added.length > 0 || applied.edited.length > 0 || applied.deleted.length > 0;
  const finalWeekRows = mutatedExpenses ? await deps.store.listExpenses(deps.userId, weekFrom, today) : weekRows;
  const finalSavingsNet = mutatedExpenses ? await deps.store.getSavingsNet(deps.userId) : savingsNet;
  const finalStats = mutatedExpenses ? computeWeekStats(finalWeekRows) : initialStats;

  const hasCashChange =
    applied.added.some((r) => !r.kind || r.kind === 'expense') ||
    applied.edited.some((r) => !r.kind || r.kind === 'expense');
  const budgetAlert = hasCashChange ? await computeBudgetAlert(deps.store, deps.userId, finalWeekRows, weekFrom, today) : '';

  const turnResult: AgentTurnResult = {
    ok: true,
    intent: result.intent,
    reply: result.reply,
    ...(result.reportRange ? { reportRange: result.reportRange } : {}),
    batchId: input.batchId,
    today,
    weekFrom,
    applied,
    budgetAlert,
    stats: {
      ...finalStats,
      savingsNet: finalSavingsNet,
      savingTarget: SAVING_TARGET,
    },
  };

  await safeLog(deps.store, {
    userId: deps.userId,
    source: input.image ? 'photo' : 'chat',
    userText: input.userText,
    aiReply: result.reply,
    intent: result.intent,
    appliedJson: JSON.stringify({
      added: applied.added.map((r) => ({ id: r.id, item: r.item, amount: r.amount, kind: r.kind })),
      edited: applied.edited.map((r) => ({ id: r.id, item: r.item, amount: r.amount, kind: r.kind })),
      deleted: applied.deleted.map((r) => ({ id: r.id, item: r.item, amount: r.amount, kind: r.kind })),
      ...(applied.budgetSet !== undefined ? { budgetSet: applied.budgetSet } : {}),
      ...(applied.remindersUpdated ? { remindersUpdated: applied.remindersUpdated } : {}),
    }),
    statsJson: JSON.stringify(turnResult.stats),
    aiMeta: `${result.provider ?? 'ai'} ${aiElapsedMs}ms`,
  });

  return turnResult;
}
