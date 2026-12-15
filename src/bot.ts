import { Bot, InputFile } from 'grammy';
import { existsSync } from 'node:fs';
import { analyzeMessage } from './ai.ts';
import { addExpenses, getMeta, listExpenses, openDb, setMeta, undoLast } from './db.ts';
import { defaultNote, rupiah, summarize, toCsv, toHtml, todayText, weekText } from './report.ts';
import { addDays, weeklyDue, wibDate } from './time.ts';

export function parseAllowedUserId(raw: string | undefined): number {
  const n = Number(raw?.trim());
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new Error('ALLOWED_TELEGRAM_USER_ID wajib diisi angka ID Telegram yang valid di .env');
  }
  return n;
}

function loadEnv(): void {
  const envUrl = new URL('../.env', import.meta.url);
  if (existsSync(envUrl)) process.loadEnvFile(envUrl);
}

async function sendWeeklyBundle(
  sendText: (text: string) => Promise<unknown>,
  sendDoc: (file: InputFile, caption?: string) => Promise<unknown>,
  db: ReturnType<typeof openDb>,
  userId: number,
  today: string,
  lytaNote?: string,
): Promise<void> {
  const from = addDays(today, -6);
  const rows = listExpenses(db, userId, from, today);
  const summary = summarize(rows, from, today);
  const note = lytaNote?.trim() || defaultNote(summary);

  await sendText(`${note}\n\n${weekText(summary)}`);
  await sendDoc(new InputFile(Buffer.from(toCsv(rows), 'utf8'), `mychat-report-${today}.csv`), 'Data mentah (.csv)');
  await sendDoc(new InputFile(Buffer.from(toHtml(summary, rows, note), 'utf8'), `mychat-report-${today}.html`), 'Laporan visual (.html)');
}

function main(): void {
  loadEnv();
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN wajib diisi di .env');
  const allowedUserId = parseAllowedUserId(process.env.ALLOWED_TELEGRAM_USER_ID);
  const geminiApiKey = process.env.GEMINI_API_KEY?.trim() || undefined;
  const openrouterApiKey = process.env.OPENROUTER_API_KEY?.trim() || undefined;
  const dbPath = process.env.SQLITE_PATH?.trim() || './data/mychat.db';

  const db = openDb(dbPath);
  const bot = new Bot(token);

  bot.use(async (ctx, next) => {
    if (ctx.from?.id !== allowedUserId) return;
    await next();
  });

  bot.command('start', (ctx) =>
    ctx.reply(
      'Aku Lyta. Kirim saja pengeluaranmu kayak chat biasa (misal: "kopi 25rb parkir 5rb"), nanti aku catat.\n\nPerintah cepat:\n/today - pengeluaran hari ini\n/report - ringkasan 7 hari\n/export - kirim ringkasan + .csv + .html\n/undo - hapus catatan terakhir',
    ),
  );

  bot.command('today', (ctx) => {
    const today = wibDate(new Date());
    const rows = listExpenses(db, allowedUserId, today, today);
    return ctx.reply(todayText(rows, today));
  });

  bot.command('report', (ctx) => {
    const today = wibDate(new Date());
    const from = addDays(today, -6);
    const rows = listExpenses(db, allowedUserId, from, today);
    return ctx.reply(weekText(summarize(rows, from, today)));
  });

  bot.command('export', async (ctx) => {
    const today = wibDate(new Date());
    await sendWeeklyBundle(
      (t) => ctx.reply(t),
      (f, c) => ctx.replyWithDocument(f, c ? { caption: c } : undefined),
      db,
      allowedUserId,
      today,
    );
  });

  bot.command('undo', (ctx) => {
    const removed = undoLast(db, allowedUserId);
    if (removed.length === 0) return ctx.reply('Tidak ada catatan yang bisa dihapus.');
    const lines = removed.map((r) => `- ${r.item} ${rupiah(r.amount)} (${r.category})`);
    return ctx.reply(`Sudah aku hapus:\n${lines.join('\n')}`);
  });

  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text.trim();
    if (!text || text.startsWith('/')) return;

    const today = wibDate(new Date());
    const from = addDays(today, -6);
    const weekRows = listExpenses(db, allowedUserId, from, today);
    const weekSummary = weekText(summarize(weekRows, from, today));

    const result = await analyzeMessage({
      userText: text,
      today,
      weekSummary,
      geminiApiKey,
      openrouterApiKey,
    });

    if (!result) {
      return ctx.reply('Lagi susah nyambung ke layanan catatan sekarang. Coba kirim ulang sebentar lagi, atau pakai /today dan /report dulu.');
    }

    if (result.intent === 'expense' && result.expenses.length > 0) {
      addExpenses(db, allowedUserId, ctx.message.message_id, result.expenses);
      const saved = result.expenses.map((e) => `- ${e.item} ${rupiah(e.amount)} (${e.category}, ${e.date})`).join('\n');
      return ctx.reply(`${result.reply}\n\nTercatat:\n${saved}`);
    }

    if (result.intent === 'report') {
      await sendWeeklyBundle(
        (t) => ctx.reply(t),
        (f, c) => ctx.replyWithDocument(f, c ? { caption: c } : undefined),
        db,
        allowedUserId,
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

  const checkWeekly = async () => {
    const due = weeklyDue(new Date(), getMeta(db, 'weekly_sent'));
    if (!due) return;
    try {
      await sendWeeklyBundle(
        (t) => bot.api.sendMessage(allowedUserId, t),
        (f, c) => bot.api.sendDocument(allowedUserId, f, c ? { caption: c } : undefined),
        db,
        allowedUserId,
        due,
      );
      setMeta(db, 'weekly_sent', due);
    } catch (err) {
      console.error('[weekly]', err);
    }
  };

  // shortcut: local polling + in-process interval; switch to webhook + cron trigger on serverless deploy.
  const timer = setInterval(checkWeekly, 15 * 60_000);
  timer.unref();
  void checkWeekly();

  const shutdown = () => {
    clearInterval(timer);
    bot.stop();
    db.close();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  console.log('[mychat] Lyta bot started (local polling, SQLite:', dbPath, ')');
  void bot.start();
}

const isEntry = process.argv[1] && new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href === import.meta.url;
if (isEntry) main();
