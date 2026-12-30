import { existsSync, readFileSync } from 'node:fs';
import { openDb, sqliteStore } from './db.ts';
import { buildReminderKeyboard, escapeHtml } from './format.ts';
import { createBot, parseAllowedUserId, sendWeeklyBundle } from './handlers.ts';
import { loadPersonaPrompt } from './parse.ts';
import { runDueReminders } from './reminders.ts';
import { addDays, weeklyDue } from './time.ts';

export { parseAllowedUserId };

function loadEnv(): void {
  const envUrl = new URL('../.env', import.meta.url);
  if (existsSync(envUrl)) process.loadEnvFile(envUrl);
}

function main(): void {
  loadEnv();
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN wajib diisi di .env');
  const allowedUserId = parseAllowedUserId(process.env.ALLOWED_TELEGRAM_USER_ID);
  const dbPath = process.env.SQLITE_PATH?.trim() || './data/mychat.db';
  const personaPrompt =
    process.env.LYTA_PERSONA_PROMPT?.trim() ||
    loadPersonaPrompt(readFileSync(new URL('../PERSONA.md', import.meta.url), 'utf8'));

  const db = openDb(dbPath);
  const store = sqliteStore(db);
  const bot = createBot({
    token,
    allowedUserId,
    personaPrompt,
    store,
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() || undefined,
    geminiModel: process.env.GEMINI_MODEL?.trim() || undefined,
    openrouterApiKey: process.env.OPENROUTER_API_KEY?.trim() || undefined,
  });

  const checkSchedules = async () => {
    const now = new Date();
    const due = weeklyDue(now, await store.getMeta('weekly_sent'));
    if (due) {
      try {
        await sendWeeklyBundle(
          (t) => bot.api.sendMessage(allowedUserId, t),
          (f, c) => bot.api.sendDocument(allowedUserId, f, c ? { caption: c } : undefined),
          store,
          allowedUserId,
          { from: addDays(due, -6), to: due },
        );
        await store.setMeta('weekly_sent', due);
      } catch (err) {
        console.error('[weekly]', err);
      }
    }
    try {
      await runDueReminders(
        {
          store,
          userId: allowedUserId,
          personaPrompt,
          geminiApiKey: process.env.GEMINI_API_KEY?.trim() || undefined,
          geminiModel: process.env.GEMINI_MODEL?.trim() || undefined,
          openrouterApiKey: process.env.OPENROUTER_API_KEY?.trim() || undefined,
          sendReminder: (text, _slot, today) =>
            bot.api.sendMessage(allowedUserId, escapeHtml(text), {
              parse_mode: 'HTML',
              reply_markup: buildReminderKeyboard(today),
            }),
        },
        now,
      );
    } catch (err) {
      console.error('[reminder]', err);
    }
  };

  // shortcut: local polling + in-process interval; Cloudflare Workers uses src/worker.ts + cron trigger.
  const timer = setInterval(checkSchedules, 15 * 60_000);
  timer.unref();
  void checkSchedules();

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
