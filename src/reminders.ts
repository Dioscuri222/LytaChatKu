import { buildFinanceSummary, computeWeekStats, safeLog, SAVING_TARGET } from './agent.ts';
import { generateReminderMessage } from './ai.ts';
import type { Store } from './d1.ts';
import { rupiah } from './report.ts';
import { reminderSlotDue, weekStartMonday, wibDate, wibDayOfWeek, wibTime, type ReminderSlot } from './time.ts';

export type ReminderDeps = {
  store: Store;
  userId: number;
  personaPrompt: string;
  geminiApiKey?: string;
  geminiModel?: string;
  openrouterApiKey?: string;
  generate?: typeof generateReminderMessage;
  sendReminder: (text: string, slot: ReminderSlot, today: string) => Promise<unknown>;
};

export type ReminderRunResult =
  | { sent: false; reason: string; slot?: ReminderSlot }
  | { sent: true; slot: ReminderSlot; text: string; usedFallback: boolean };

export function remindersEnabledKey(userId: number): string {
  return `reminders_enabled_${userId}`;
}

export function remindersSnoozeKey(userId: number): string {
  return `reminders_snooze_${userId}`;
}

export function remindersDoneKey(userId: number): string {
  return `reminders_done_${userId}`;
}

function reminderSentKey(userId: number, slot: ReminderSlot): string {
  return `reminder_sent_${slot}_${userId}`;
}

function fallbackReminderText(slot: ReminderSlot, savingRemaining: number, cashRemaining: number): string {
  if (slot === 'monday_reset') {
    return 'Senin baru nih — pemasukan minggu ini mulai dari Rp0 lagi ya. Kabarin kalau udah ada uang masuk biar langsung kucatet.';
  }
  if (slot === 'lunch') {
    return `Udah lewat jam makan siang, belum ada catatan hari ini. Jangan lupa catet jajanmu ya, sisa uang minggu ini ${rupiah(cashRemaining)}.`;
  }
  if (savingRemaining > 0) {
    return `Malam-malam cek sebentar ya: tabungan minggu ini masih kurang ${rupiah(savingRemaining)} dari target ${rupiah(SAVING_TARGET)}. Kalau ada pengeluaran hari ini, catet sekarang biar nggak lupa.`;
  }
  return 'Udah malam, hari ini belum ada catatan sama sekali. Kalau memang lagi irit nggak jajan, keren juga sih.';
}

export async function runDueReminders(deps: ReminderDeps, now = new Date()): Promise<ReminderRunResult> {
  const today = wibDate(now);
  const enabled = await deps.store.getMeta(remindersEnabledKey(deps.userId));
  if (enabled === '0') return { sent: false, reason: 'disabled' };

  const snoozeUntil = await deps.store.getMeta(remindersSnoozeKey(deps.userId));
  if (snoozeUntil && snoozeUntil >= today) return { sent: false, reason: 'snoozed' };

  const [sentMonday, sentLunch, sentEvening] = await Promise.all([
    deps.store.getMeta(reminderSentKey(deps.userId, 'monday_reset')),
    deps.store.getMeta(reminderSentKey(deps.userId, 'lunch')),
    deps.store.getMeta(reminderSentKey(deps.userId, 'evening')),
  ]);

  const slot = reminderSlotDue(now, {
    monday_reset: sentMonday,
    lunch: sentLunch,
    evening: sentEvening,
  });
  if (!slot) return { sent: false, reason: 'not_due' };

  const weekFrom = weekStartMonday(today);
  const [weekRows, savingsNet, doneDay] = await Promise.all([
    deps.store.listExpenses(deps.userId, weekFrom, today),
    deps.store.getSavingsNet(deps.userId),
    deps.store.getMeta(remindersDoneKey(deps.userId)),
  ]);

  const todayRows = weekRows.filter((r) => r.date === today);
  const todayCashExpenses = todayRows.filter((r) => !r.kind || r.kind === 'expense');
  const stats = computeWeekStats(weekRows);
  const savingRemaining = Math.max(0, SAVING_TARGET - stats.savingIn);
  const day = wibDayOfWeek(now); // 0=Sun..6=Sat

  let reason = '';
  if (slot === 'monday_reset') {
    reason = 'Senin pagi: ingatkan minggu baru dimulai dengan pemasukan Rp0 dan siap catat pemasukan/pengeluaran baru.';
  } else if (slot === 'lunch') {
    if (todayCashExpenses.length > 0) return { sent: false, slot, reason: 'already_logged_today' };
    reason = 'Sudah jam 13:00 WIB (lewat jam makan siang) dan belum ada pengeluaran tercatat hari ini. Ingatkan untuk mencatat makan siang/jajan.';
  } else {
    const isWeekendStretch = day === 5 || day === 6;
    const emptyToday = todayRows.length === 0 && doneDay !== today;
    const savingBehind = isWeekendStretch && savingRemaining > 0;
    if (!emptyToday && !savingBehind) return { sent: false, slot, reason: 'evening_not_needed' };
    reason = savingBehind
      ? `Sudah jam 21:00 WIB menjelang akhir minggu dan target tabungan Rp120.000 masih kurang ${rupiah(savingRemaining)}. Ingatkan secara halus${emptyToday ? ' sekaligus tanya apakah ada pengeluaran hari ini' : ''}.`
      : 'Sudah jam 21:00 WIB dan hari ini belum ada catatan sama sekali. Tanya santai apakah lupa nyatet atau memang lagi irit.';
  }

  const financeSummary = buildFinanceSummary(stats, savingsNet, weekFrom, today);
  const gen = deps.generate ?? generateReminderMessage;
  const aiText = await gen({
    personaPrompt: deps.personaPrompt,
    slot,
    today,
    nowTime: wibTime(now),
    financeSummary,
    reason,
    geminiApiKey: deps.geminiApiKey,
    geminiModel: deps.geminiModel,
    openrouterApiKey: deps.openrouterApiKey,
  });

  const usedFallback = !aiText;
  const text = aiText ?? fallbackReminderText(slot, savingRemaining, stats.cashRemaining);

  await deps.sendReminder(text, slot, today);
  await Promise.all([
    deps.store.setMeta(reminderSentKey(deps.userId, slot), today),
    safeLog(deps.store, {
      userId: deps.userId,
      source: 'reminder',
      userText: `[cron:${slot}] ${reason}`,
      aiReply: text,
      intent: slot,
      appliedJson: '{}',
      statsJson: JSON.stringify({ ...stats, savingsNet }),
      aiMeta: usedFallback ? 'fallback' : 'ai',
    }),
  ]);
  return { sent: true, slot, text, usedFallback };
}
