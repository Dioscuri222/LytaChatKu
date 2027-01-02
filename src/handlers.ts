import { Bot, InputFile } from 'grammy';
import type { UserFromGetMe } from 'grammy/types';
import { computeWeekStats, kindPrefix, runAgentTurn, safeLog, SAVING_TARGET } from './agent.ts';
import { analyzeMessage, toBase64, type ImageInput } from './ai.ts';
import type { Store } from './d1.ts';
import { escapeHtml, formatAgentReplyHtml, formatRowHtml } from './format.ts';
import { parseAmount, type DateRange, type EntryKind } from './parse.ts';
import { remindersDoneKey, remindersEnabledKey, remindersSnoozeKey } from './reminders.ts';
import { defaultNote, rupiah, summarize, toHtml, toKeepText, todayText, weekText } from './report.ts';
import { addDays, weekStartMonday, wibDate } from './time.ts';

const encoder = new TextEncoder();
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

export type BotConfig = {
  token: string;
  allowedUserId: number;
  personaPrompt: string;
  store: Store;
  geminiApiKey?: string;
  geminiModel?: string;
  openrouterApiKey?: string;
  botInfo?: UserFromGetMe;
  analyze?: typeof analyzeMessage;
  now?: () => Date;
  fetchFile?: (fileId: string, getFilePath: () => Promise<string | undefined>) => Promise<ImageInput | null>;
};

export function parseAllowedUserId(raw: string | undefined): number {
  const n = Number(raw?.trim());
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new Error('ALLOWED_TELEGRAM_USER_ID wajib diisi angka ID Telegram yang valid');
  }
  return n;
}

function parseDaysArg(arg: string | undefined): number {
  const n = Number(arg?.trim());
  return Number.isInteger(n) && n >= 1 && n <= 90 ? n : 7;
}

export async function sendWeeklyBundle(
  sendText: (text: string) => Promise<unknown>,
  sendDoc: (file: InputFile, caption?: string) => Promise<unknown>,
  store: Store,
  userId: number,
  range: DateRange,
  lytaNote?: string,
): Promise<void> {
  const rows = await store.listExpenses(userId, range.from, range.to);
  const summary = summarize(rows, range.from, range.to);
  const note = lytaNote?.trim() || defaultNote(summary);

  await sendText(`${note}\n\n${weekText(summary)}`);
  await sendDoc(new InputFile(encoder.encode(toKeepText(rows)), `mychat-keep-${range.to}.txt`), 'Catatan siap copy-paste ke Google Keep (.txt)');
  await sendDoc(new InputFile(encoder.encode(toHtml(summary, rows, note)), `mychat-report-${range.to}.html`), 'Laporan visual (.html)');
}

function mimeFromPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

export function createBot(cfg: BotConfig): Bot {
  const bot = new Bot(cfg.token, cfg.botInfo ? { botInfo: cfg.botInfo } : undefined);
  const analyze = cfg.analyze ?? analyzeMessage;
  const getNow = cfg.now ?? (() => new Date());

  const defaultFetchFile = async (_fileId: string, getFilePath: () => Promise<string | undefined>): Promise<ImageInput | null> => {
    const filePath = await getFilePath();
    if (!filePath) return null;
    const res = await fetch(`https://api.telegram.org/file/bot${cfg.token}/${filePath}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_PHOTO_BYTES) return null;
    return { dataBase64: toBase64(new Uint8Array(buf)), mimeType: mimeFromPath(filePath) };
  };
  const fetchImage = cfg.fetchFile ?? defaultFetchFile;

  bot.use(async (ctx, next) => {
    if (ctx.from?.id !== cfg.allowedUserId) return;
    await next();
  });

  bot.command('start', (ctx) =>
    ctx.reply(
      'Aku Lyta. Kirim saja pengeluaranmu kayak chat biasa (misal: "kopi 25rb parkir 5rb", "+100rb", atau "kopi tadi salah harusnya 20rb") atau foto struk, nanti aku urus.\n\nPerintah cepat:\n/today - pengeluaran hari ini\n/report [hari] - ringkasan (default 7 hari)\n/export [hari] - kirim ringkasan + Google Keep (.txt) + .html\n/budget [nominal] - atur batas mingguan (0 = nonaktif)\n/remind [on|off|snooze|status] - atur pengingat harian\n/find <kata> - cari transaksi\n/edit <id> <nominal> - ubah nominal\n/del <id> - hapus item tertentu\n/undo - hapus catatan terakhir',
    ),
  );

  bot.command('budget', async (ctx) => {
    const arg = ctx.match?.trim();
    const key = `weekly_budget_${cfg.allowedUserId}`;
    if (!arg) {
      const cur = Number((await cfg.store.getMeta(key)) ?? '0');
      return ctx.reply(cur > 0 ? `Budget mingguan saat ini: ${rupiah(cur)}` : 'Budget mingguan belum diatur. Contoh: /budget 350rb');
    }
    if (arg === '0' || arg.toLowerCase() === 'off') {
      await cfg.store.setMeta(key, '0');
      return ctx.reply('Budget mingguan dinonaktifkan.');
    }
    const amt = parseAmount(arg);
    if (amt === null) return ctx.reply('Format nominal tidak valid. Contoh: /budget 350rb');
    await cfg.store.setMeta(key, String(amt));
    return ctx.reply(`Budget mingguan diset ke ${rupiah(amt)}.`);
  });

  bot.command('remind', async (ctx) => {
    const arg = (ctx.match?.trim() || 'status').toLowerCase();
    const today = wibDate(getNow());
    const enabledKey = remindersEnabledKey(cfg.allowedUserId);
    const snoozeKey = remindersSnoozeKey(cfg.allowedUserId);

    if (arg === 'on') {
      await Promise.all([cfg.store.setMeta(enabledKey, '1'), cfg.store.setMeta(snoozeKey, '')]);
      return ctx.reply('Pengingat otomatis diaktifkan (Senin 08:00, makan siang 13:00, malam 21:00 WIB — hanya kalau perlu).');
    }
    if (arg === 'off') {
      await cfg.store.setMeta(enabledKey, '0');
      return ctx.reply('Pengingat otomatis dimatikan. Kirim /remind on kapan saja untuk menyalakan lagi.');
    }
    if (arg === 'snooze') {
      await cfg.store.setMeta(snoozeKey, today);
      return ctx.reply(`Pengingat hari ini (${today}) dibisukan.`);
    }
    const [enabled, snoozeUntil] = await Promise.all([cfg.store.getMeta(enabledKey), cfg.store.getMeta(snoozeKey)]);
    const isOn = enabled !== '0';
    const snoozed = Boolean(snoozeUntil && snoozeUntil >= today);
    const status = !isOn ? 'Nonaktif' : snoozed ? `Aktif (dibisukan s.d. ${snoozeUntil})` : 'Aktif';
    return ctx.reply(`Status pengingat: ${status}\nJadwal: Senin 08:00, 13:00 (kalau belum catat), 21:00 WIB.\nPakai: /remind on | off | snooze`);
  });

  bot.command('find', async (ctx) => {
    const q = ctx.match?.trim();
    if (!q) return ctx.reply('Contoh: /find kopi');
    const found = await cfg.store.findExpenses(cfg.allowedUserId, q, 10);
    if (found.length === 0) return ctx.reply(`Tidak ada catatan yang cocok dengan "${q}".`);
    const lines = found.map((r) => `#${r.id} ${r.date} - ${kindPrefix(r.kind)}${r.item} ${rupiah(r.amount)} (${r.category})`);
    return ctx.reply(lines.join('\n'));
  });

  bot.command('edit', async (ctx) => {
    const m = ctx.match?.trim().match(/^(\d+)\s+(.+)$/);
    if (!m) return ctx.reply('Format: /edit <id> <nominal>. Contoh: /edit 12 20rb');
    const id = Number(m[1]);
    const amt = parseAmount(m[2]);
    if (!Number.isSafeInteger(id) || id <= 0 || amt === null) {
      return ctx.reply('ID atau nominal tidak valid. Contoh: /edit 12 20rb');
    }
    const ok = await cfg.store.updateExpenseAmount(cfg.allowedUserId, id, amt);
    return ctx.reply(ok ? `Catatan #${id} diubah menjadi ${rupiah(amt)}.` : `Catatan #${id} tidak ditemukan.`);
  });

  bot.command('del', async (ctx) => {
    const id = Number(ctx.match?.trim());
    if (!Number.isSafeInteger(id) || id <= 0) return ctx.reply('Format: /del <id>');
    const ok = await cfg.store.deleteExpenseById(cfg.allowedUserId, id);
    return ctx.reply(ok ? `Dihapus #${id}.` : `Catatan #${id} tidak ditemukan.`);
  });

  bot.command('today', async (ctx) => {
    const today = wibDate(getNow());
    const rows = await cfg.store.listExpenses(cfg.allowedUserId, today, today);
    return ctx.reply(todayText(rows, today));
  });

  bot.command('report', async (ctx) => {
    const today = wibDate(getNow());
    const days = parseDaysArg(ctx.match);
    const from = addDays(today, -(days - 1));
    const rows = await cfg.store.listExpenses(cfg.allowedUserId, from, today);
    return ctx.reply(weekText(summarize(rows, from, today)));
  });

  bot.command('export', async (ctx) => {
    const today = wibDate(getNow());
    const days = parseDaysArg(ctx.match);
    const from = addDays(today, -(days - 1));
    await sendWeeklyBundle(
      (t) => ctx.reply(t),
      (f, c) => ctx.replyWithDocument(f, c ? { caption: c } : undefined),
      cfg.store,
      cfg.allowedUserId,
      { from, to: today },
    );
  });

  bot.command('undo', async (ctx) => {
    const removed = await cfg.store.undoLast(cfg.allowedUserId);
    if (removed.length === 0) return ctx.reply('Tidak ada catatan yang bisa dihapus.');
    const lines = removed.map((r) => `- ${r.item} ${rupiah(r.amount)} (${r.category})`);
    return ctx.reply(`Sudah aku hapus:\n${lines.join('\n')}`);
  });

  bot.on('callback_query:data', async (ctx) => {
    const data = ctx.callbackQuery.data;

    if (data.startsWith('cb:undo:')) {
      const batch = Number(data.slice('cb:undo:'.length));
      if (!Number.isSafeInteger(batch) || batch <= 0) {
        await ctx.answerCallbackQuery({ text: 'Batch tidak valid.' });
        return;
      }
      const removed = await cfg.store.deleteBatch(cfg.allowedUserId, batch);
      if (removed.length === 0) {
        await ctx.answerCallbackQuery({ text: 'Catatan sudah pernah dihapus.' });
        await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
        return;
      }
      const lines = removed.map((r) => `• <s>${escapeHtml(kindPrefix(r.kind) + r.item + ' ' + rupiah(r.amount))}</s>`);
      await safeLog(cfg.store, {
        userId: cfg.allowedUserId,
        source: 'callback',
        userText: data,
        aiReply: 'Catatan dibatalkan.',
        intent: 'callback',
        appliedJson: JSON.stringify({ deleted: removed.map((r) => ({ id: r.id, item: r.item, amount: r.amount, kind: r.kind })) }),
        statsJson: '{}',
      });
      await ctx.answerCallbackQuery({ text: 'Catatan dibatalkan.' });
      await ctx
        .editMessageText(`<b>Dibatalkan</b>\n${lines.join('\n')}`, { parse_mode: 'HTML' })
        .catch(() => {});
      return;
    }

    if (data.startsWith('cb:kind:')) {
      const parts = data.split(':');
      const id = Number(parts[2]);
      const targetKind = parts[3] as EntryKind | undefined;
      if (!Number.isSafeInteger(id) || id <= 0 || (targetKind !== 'saving_out' && targetKind !== 'expense')) {
        await ctx.answerCallbackQuery({ text: 'Aksi tidak valid.' });
        return;
      }
      const updated = await cfg.store.updateExpense(cfg.allowedUserId, id, { kind: targetKind });
      if (!updated) {
        await ctx.answerCallbackQuery({ text: 'Catatan tidak ditemukan.' });
        await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
        return;
      }
      const today = wibDate(getNow());
      const weekFrom = weekStartMonday(today);
      const weekRows = await cfg.store.listExpenses(cfg.allowedUserId, weekFrom, today);
      const stats = computeWeekStats(weekRows);
      const label = targetKind === 'saving_out' ? 'Dipindah ke potong tabungan.' : 'Dipindah ke pengeluaran harian.';
      await safeLog(cfg.store, {
        userId: cfg.allowedUserId,
        source: 'callback',
        userText: data,
        aiReply: label,
        intent: 'callback',
        appliedJson: JSON.stringify({ edited: [{ id: updated.id, item: updated.item, amount: updated.amount, kind: updated.kind }] }),
        statsJson: JSON.stringify(stats),
      });
      await ctx.answerCallbackQuery({ text: label });
      await ctx
        .editMessageText(
          `<b>Diperbarui</b>\n${formatRowHtml(updated, true)}\n\n<i>Sisa minggu ini: ${escapeHtml(rupiah(stats.cashRemaining))} · Tabungan: ${escapeHtml(rupiah(stats.savingIn))} / ${escapeHtml(rupiah(SAVING_TARGET))}</i>`,
          { parse_mode: 'HTML' },
        )
        .catch(() => {});
      return;
    }

    if (data.startsWith('cb:rem:done:')) {
      const date = data.slice('cb:rem:done:'.length);
      await cfg.store.setMeta(remindersDoneKey(cfg.allowedUserId), date);
      await ctx.answerCallbackQuery({ text: 'Sip, pengingat malam hari ini dilewati.' });
      await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
      return;
    }

    if (data.startsWith('cb:rem:snooze:')) {
      const date = data.slice('cb:rem:snooze:'.length);
      await cfg.store.setMeta(remindersSnoozeKey(cfg.allowedUserId), date);
      await ctx.answerCallbackQuery({ text: 'Oke, pengingat dibisukan hari ini.' });
      await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
      return;
    }

    if (data.startsWith('cb:export:')) {
      const days = parseDaysArg(data.slice('cb:export:'.length));
      const today = wibDate(getNow());
      const from = addDays(today, -(days - 1));
      await ctx.answerCallbackQuery({ text: 'Mengirim laporan...' });
      await sendWeeklyBundle(
        (t) => ctx.reply(t),
        (f, c) => ctx.replyWithDocument(f, c ? { caption: c } : undefined),
        cfg.store,
        cfg.allowedUserId,
        { from, to: today },
      );
      return;
    }

    await ctx.answerCallbackQuery();
  });

  async function processAiTurn(ctx: Parameters<Parameters<typeof bot.on>[1]>[0], userText: string, image?: ImageInput) {
    const msgId = ctx.message?.message_id ?? 0;
    if (msgId && (await cfg.store.hasBatch(cfg.allowedUserId, msgId))) return;
    if (typeof ctx.replyWithChatAction === 'function') {
      void ctx.replyWithChatAction('typing').catch(() => {});
    }

    const turn = await runAgentTurn(
      {
        store: cfg.store,
        userId: cfg.allowedUserId,
        personaPrompt: cfg.personaPrompt,
        geminiApiKey: cfg.geminiApiKey,
        geminiModel: cfg.geminiModel,
        openrouterApiKey: cfg.openrouterApiKey,
        analyze,
      },
      { userText, batchId: msgId, image, now: getNow() },
    );

    if (!turn) {
      await ctx.reply(
        image
          ? 'Foto belum bisa kubaca sekarang (Gemini lagi limit atau gambar kurang jelas). Kirim teks saja dulu ya.'
          : 'Lagi susah nyambung ke layanan catatan sekarang. Coba kirim ulang sebentar lagi, atau pakai /today dan /report dulu.',
      );
      return;
    }

    if (turn.intent === 'report') {
      const range = turn.reportRange ?? { from: turn.weekFrom, to: turn.today };
      await sendWeeklyBundle(
        (t) => ctx.reply(t),
        (f, c) => ctx.replyWithDocument(f, c ? { caption: c } : undefined),
        cfg.store,
        cfg.allowedUserId,
        range,
        turn.reply,
      );
      return;
    }

    const html = formatAgentReplyHtml(turn, userText);
    await ctx.reply(html, { parse_mode: 'HTML' });
  }

  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text.trim();
    if (!text || text.startsWith('/')) return;
    await processAiTurn(ctx, text);
  });

  bot.on('message:photo', async (ctx) => {
    const largest = ctx.message.photo.at(-1);
    if (!largest) return;
    if (largest.file_size && largest.file_size > MAX_PHOTO_BYTES) {
      await ctx.reply('Fotonya kebesaran (>5MB). Kompres dulu atau kirim teks saja ya.');
      return;
    }
    const image = await fetchImage(largest.file_id, async () => (await ctx.getFile()).file_path);
    if (!image) {
      await ctx.reply('Gagal mengambil foto dari Telegram. Coba kirim ulang atau ketik saja.');
      return;
    }
    const caption = ctx.message.caption?.trim() || 'Catat pengeluaran dari foto struk atau catatan ini.';
    await processAiTurn(ctx, caption, image);
  });

  bot.catch((err) => {
    console.error('[bot]', err.error);
  });

  return bot;
}
