import { InlineKeyboard } from 'grammy';
import { kindPrefix, type AgentTurnResult } from './agent.ts';
import type { Row } from './db.ts';
import { rupiah } from './report.ts';

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function formatRowHtml(r: Row, includeId = false): string {
  const idTag = includeId ? `#${r.id} ` : '';
  const main = `${idTag}${kindPrefix(r.kind)}${r.item} ${rupiah(r.amount)}`;
  return `• <b>${escapeHtml(main)}</b> <i>(${escapeHtml(r.category)}, ${escapeHtml(r.date)})</i>`;
}

export function formatAgentReplyHtml(turn: AgentTurnResult): string {
  const parts: string[] = [escapeHtml(turn.reply)];
  const { added, edited, deleted, budgetSet, remindersUpdated } = turn.applied;

  if (added.length > 0) {
    parts.push(`<b>Tercatat</b>\n${added.map((r) => formatRowHtml(r)).join('\n')}`);
  }
  if (edited.length > 0) {
    parts.push(`<b>Diubah</b>\n${edited.map((r) => formatRowHtml(r, true)).join('\n')}`);
  }
  if (deleted.length > 0) {
    const lines = deleted.map(
      (r) => `• <s>#${r.id} ${escapeHtml(kindPrefix(r.kind) + r.item + ' ' + rupiah(r.amount))}</s>`,
    );
    parts.push(`<b>Dihapus</b>\n${lines.join('\n')}`);
  }
  if (budgetSet !== undefined) {
    parts.push(
      budgetSet > 0
        ? `<b>Budget mingguan:</b> ${escapeHtml(rupiah(budgetSet))}`
        : '<b>Budget mingguan:</b> dinonaktifkan',
    );
  }
  if (remindersUpdated) {
    const bits: string[] = [];
    if (remindersUpdated.enabled === true) bits.push('aktif');
    if (remindersUpdated.enabled === false) bits.push('nonaktif');
    if (remindersUpdated.snoozeDate) bits.push(`ditunda s.d. ${remindersUpdated.snoozeDate}`);
    if (bits.length > 0) parts.push(`<b>Pengingat:</b> ${escapeHtml(bits.join(', '))}`);
  }

  const hasMoneyMutation = added.length > 0 || edited.length > 0 || deleted.length > 0;
  if (hasMoneyMutation) {
    parts.push(
      `<i>Sisa minggu ini: ${escapeHtml(rupiah(turn.stats.cashRemaining))} · Tabungan: ${escapeHtml(rupiah(turn.stats.savingIn))} / ${escapeHtml(rupiah(turn.stats.savingTarget))}</i>`,
    );
  }

  if (turn.budgetAlert) {
    parts.push(`<b>${escapeHtml(turn.budgetAlert)}</b>`);
  }

  return parts.join('\n\n');
}

export function buildTurnKeyboard(turn: AgentTurnResult): InlineKeyboard | undefined {
  const { added } = turn.applied;
  if (added.length === 0) return undefined;

  const kb = new InlineKeyboard().text('↩ Undo', `cb:undo:${turn.batchId}`);
  if (added.length === 1) {
    const row = added[0];
    if (!row.kind || row.kind === 'expense') {
      kb.text('💰 Potong Tabungan', `cb:kind:${row.id}:saving_out`);
    } else if (row.kind === 'saving_out') {
      kb.text('🧾 Pindah ke Harian', `cb:kind:${row.id}:expense`);
    }
  }
  return kb;
}

export function buildReminderKeyboard(today: string): InlineKeyboard {
  return new InlineKeyboard()
    .text('✅ Sudah catat semua', `cb:rem:done:${today}`)
    .text('🔕 Bisukan hari ini', `cb:rem:snooze:${today}`);
}

export function buildReportKeyboard(days = 7): InlineKeyboard {
  return new InlineKeyboard().text('📄 Export Keep & HTML', `cb:export:${days}`);
}
