import { Bot, InputFile } from 'grammy';
import type { UserFromGetMe } from 'grammy/types';
import { analyzeMessage } from './ai.ts';
import type { Store } from './d1.ts';
import { defaultNote, rupiah, summarize, toCsv, toHtml, todayText, weekText } from './report.ts';
import { addDays, wibDate } from './time.ts';

const encoder = new TextEncoder();

export type BotConfig = {
  token: string;
  allowedUserId: number;
  personaPrompt: string;
  store: Store;
  geminiApiKey?: string;
  geminiModel?: string;
  openrouterApiKey?: string;
  botInfo?: UserFromGetMe;
};

export function parseAllowedUserId(raw: string | undefined): number {
  const n = Number(raw?.trim());
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new Error('ALLOWED_TELEGRAM_USER_ID wajib diisi angka ID Telegram yang valid');
  }
  return n;
}

export async function sendWeeklyBundle(
  sendText: (text: string) => Promise<unknown>,
  sendDoc: (file: InputFile, caption?: string) => Promise<unknown>,
  store: Store,
  userId: number,
  today: string,
  lytaNote?: string,
): Promise<void> {
  const from = addDays(today, -6);
  const rows = await store.listExpenses(userId, from, today);
  const summary = summarize(rows, from, today);
  const note = lytaNote?.trim() || defaultNote(summary);

  await sendText(`${note}\n\n${weekText(summary)}`);
  await sendDoc(new InputFile(encoder.encode(toCsv(rows)), `mychat-report-${today}.csv`), 'Data mentah (.csv)');
  await sendDoc(new InputFile(encoder.encode(toHtml(summary, rows, note)), `mychat-report-${today}.html`), 'Laporan visual (.html)');
}

export function createBot(cfg: BotConfig): Bot {
  const bot = new Bot(cfg.token, cfg.botInfo ? { botInfo: cfg.botInfo } : undefined);

  bot.use(async (ctx, next) => {
    if (ctx.from?.id !== cfg.allowedUserId) return;
    await next();
  });

  bot.command('start', (ctx) =>
    ctx.reply(
      'Aku Lyta. Kirim saja pengeluaranmu kayak chat biasa (misal: "kopi 25rb parkir 5rb"), nanti aku catat.\n\nPerintah cepat:\n/today - pengeluaran hari ini\n/report - ringkasan 7 hari\n/export - kirim ringkasan + .csv + .html\n/undo - hapus catatan terakhir',
    ),
  );

  bot.command('today', async (ctx) => {
    const today = wibDate(new Date());
    const rows = await cfg.store.listExpenses(cfg.allowedUserId, today, today);
    return ctx.reply(todayText(rows, today));
  });

  bot.command('report', async (ctx) => {
    const today = wibDate(new Date());
    const from = addDays(today, -6);
    const rows = await cfg.store.listExpenses(cfg.allowedUserId, from, today);
    return ctx.reply(weekText(summarize(rows, from, today)));
  });

  bot.command('export', async (ctx) => {
    const today = wibDate(new Date());
    await sendWeeklyBundle(
      (t) => ctx.reply(t),
      (f, c) => ctx.replyWithDocument(f, c ? { caption: c } : undefined),
      cfg.store,
      cfg.allowedUserId,
      today,
    );
  });

  bot.command('undo', async (ctx) => {
    const removed = await cfg.store.undoLast(cfg.allowedUserId);
    if (removed.length === 0) return ctx.reply('Tidak ada catatan yang bisa dihapus.');
    const lines = removed.map((r) => `- ${r.item} ${rupiah(r.amount)} (${r.category})`);
    return ctx.reply(`Sudah aku hapus:\n${lines.join('\n')}`);
  });

  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text.trim();
    if (!text || text.startsWith('/')) return;

    const today = wibDate(new Date());
    const from = addDays(today, -6);
    const weekRows = await cfg.store.listExpenses(cfg.allowedUserId, from, today);
    const weekSummary = weekText(summarize(weekRows, from, today));

    const result = await analyzeMessage({
      personaPrompt: cfg.personaPrompt,
      userText: text,
      today,
      weekSummary,
      geminiApiKey: cfg.geminiApiKey,
      geminiModel: cfg.geminiModel,
      openrouterApiKey: cfg.openrouterApiKey,
    });

    if (!result) {
      return ctx.reply('Lagi susah nyambung ke layanan catatan sekarang. Coba kirim ulang sebentar lagi, atau pakai /today dan /report dulu.');
    }

    if (result.intent === 'expense' && result.expenses.length > 0) {
      await cfg.store.addExpenses(cfg.allowedUserId, ctx.message.message_id, result.expenses);
      const saved = result.expenses.map((e) => `- ${e.item} ${rupiah(e.amount)} (${e.category}, ${e.date})`).join('\n');
      return ctx.reply(`${result.reply}\n\nTercatat:\n${saved}`);
    }

    if (result.intent === 'report') {
      await sendWeeklyBundle(
        (t) => ctx.reply(t),
        (f, c) => ctx.replyWithDocument(f, c ? { caption: c } : undefined),
        cfg.store,
        cfg.allowedUserId,
        today,
        result.reply,
      );
      return;
    }

    return ctx.reply(result.reply);
  });

  bot.catch((err) => {
    console.error('[bot]', err.error);
  });

  return bot;
}
