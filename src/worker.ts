import { webhookCallback } from 'grammy';
import type { UserFromGetMe } from 'grammy/types';
import { d1Store, type D1Like } from './d1.ts';
import { buildReminderKeyboard, escapeHtml } from './format.ts';
import { createBot, parseAllowedUserId, sendWeeklyBundle } from './handlers.ts';
import { runDueReminders } from './reminders.ts';
import { weekStartMonday, weeklyDue } from './time.ts';

export type Env = {
  DB: D1Like;
  TELEGRAM_BOT_TOKEN: string;
  ALLOWED_TELEGRAM_USER_ID: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  LYTA_PERSONA_PROMPT: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  OPENROUTER_API_KEY?: string;
};

let cachedBotInfo: UserFromGetMe | undefined;

async function buildWorkerBot(env: Env) {
  const allowedUserId = parseAllowedUserId(env.ALLOWED_TELEGRAM_USER_ID);
  const store = d1Store(env.DB);
  const bot = createBot({
    token: env.TELEGRAM_BOT_TOKEN,
    allowedUserId,
    personaPrompt: env.LYTA_PERSONA_PROMPT,
    store,
    geminiApiKey: env.GEMINI_API_KEY,
    geminiModel: env.GEMINI_MODEL,
    openrouterApiKey: env.OPENROUTER_API_KEY,
    botInfo: cachedBotInfo,
  });
  if (!cachedBotInfo) {
    await bot.init();
    cachedBotInfo = bot.botInfo;
  }
  return { bot, store, allowedUserId };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') {
      return new Response('ok');
    }
    if (request.method === 'POST' && url.pathname === '/webhook') {
      const secret = env.TELEGRAM_WEBHOOK_SECRET?.trim();
      if (!secret) return new Response('webhook secret not configured', { status: 500 });
      if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== secret) {
        return new Response('unauthorized', { status: 401 });
      }
      const { bot } = await buildWorkerBot(env);
      const handle = webhookCallback(bot, 'cloudflare-mod', { secretToken: secret, timeoutMilliseconds: 25_000 });
      return handle(request);
    }
    return new Response('not found', { status: 404 });
  },

  async scheduled(_controller: unknown, env: Env): Promise<void> {
    const { bot, store, allowedUserId } = await buildWorkerBot(env);
    const now = new Date();
    const due = weeklyDue(now, await store.getMeta('weekly_sent'));
    if (due) {
      await sendWeeklyBundle(
        (t) => bot.api.sendMessage(allowedUserId, t),
        (f, c) => bot.api.sendDocument(allowedUserId, f, c ? { caption: c } : undefined),
        store,
        allowedUserId,
        { from: weekStartMonday(due), to: due },
      );
      await store.setMeta('weekly_sent', due);
    }

    await runDueReminders(
      {
        store,
        userId: allowedUserId,
        personaPrompt: env.LYTA_PERSONA_PROMPT,
        geminiApiKey: env.GEMINI_API_KEY,
        geminiModel: env.GEMINI_MODEL,
        openrouterApiKey: env.OPENROUTER_API_KEY,
        sendReminder: (text, _slot, today) =>
          bot.api.sendMessage(allowedUserId, escapeHtml(text), {
            parse_mode: 'HTML',
            reply_markup: buildReminderKeyboard(today),
          }),
      },
      now,
    );
  },
};
