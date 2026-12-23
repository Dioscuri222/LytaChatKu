import { Bot, InputFile } from 'grammy';
import type { UserFromGetMe } from 'grammy/types';
import { analyzeMessage, toBase64, type ChatTurn, type ImageInput } from './ai.ts';
import type { Store } from './d1.ts';
import { parseAmount, tryFastExpense, type DateRange } from './parse.ts';
import { defaultNote, rupiah, summarize, toHtml, toKeepText, todayText, weekText } from './report.ts';
import { addDays, wibDate, wibTime } from './time.ts';

const encoder = new TextEncoder();
const MAX_HISTORY_TURNS = 6;
const MAX_MEMORIES = 40;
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

async function saveMemories(store: Store, userId: number, prev: string[], incoming: string[]): Promise<void> {
  if (incoming.length === 0) return;
  const merged = [...prev];
  for (const fact of incoming) {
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
  const next = [...prev, { role: 'user' as const, text: userText.slice(0, 300) }, { role: 'assistant' as const, text: reply.slice(0, 300) }];
  await store.setMeta(`history_${userId}`, JSON.stringify(next.slice(-MAX_HISTORY_TURNS)));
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
      'Aku Lyta. Kirim saja pengeluaranmu kayak chat biasa (misal: "kopi 25rb parkir 5rb", "+100rb") atau foto struk, nanti aku catat.\n\nPerintah cepat:\n/today - pengeluaran hari ini\n/report [hari] - ringkasan (default 7 hari)\n/export [hari] - kirim ringkasan + Google Keep (.txt) + .html\n/budget [nominal] - atur batas mingguan (0 = nonaktif)\n/find <kata> - cari transaksi\n/edit <id> <nominal> - ubah nominal\n/del <id> - hapus item tertentu\n/undo - hapus catatan terakhir',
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

  bot.command('find', async (ctx) => {
    const q = ctx.match?.trim();
    if (!q) return ctx.reply('Contoh: /find kopi');
    const found = await cfg.store.findExpenses(cfg.allowedUserId, q, 10);
    if (found.length === 0) return ctx.reply(`Tidak ada catatan yang cocok dengan "${q}".`);
    const lines = found.map((r) => `#${r.id} ${r.date} - ${r.kind === 'income' ? '+' : ''}${r.item} ${rupiah(r.amount)} (${r.category})`);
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

  const WEEKLY_INCOME = 500_000;
  const SAVING_TARGET = 120_000;

  function savingSuggestion(incomeAmount: number): string {
    if (!Number.isFinite(incomeAmount) || incomeAmount <= 0) return '';
    const half = Math.round(incomeAmount * 0.5);
    const save = Math.min(half, SAVING_TARGET);
    const pct = Math.round((save / incomeAmount) * 100);
    const remaining = Math.max(0, SAVING_TARGET - save);
    if (remaining === 0) {
      return `\n\nSaran nabung: sisihkan ${rupiah(save)} (${pct}%) untuk capai target ${rupiah(SAVING_TARGET)}.`;
    }
    return `\n\nSaran nabung (1/2): sisihkan ${rupiah(save)} (${pct}%) dari ${rupiah(incomeAmount)} — kurang ${rupiah(remaining)} lagi menuju target ${rupiah(SAVING_TARGET)}.`;
  }

  async function checkBudgetAlert(today: string): Promise<string> {
    const budget = Number((await cfg.store.getMeta(`weekly_budget_${cfg.allowedUserId}`)) ?? '0');
    if (!Number.isFinite(budget) || budget <= 0) return '';
    const rows = await cfg.store.listExpenses(cfg.allowedUserId, addDays(today, -6), today);
    const total = summarize(rows, addDays(today, -6), today).total;
    const pct = Math.round((total / budget) * 100);
    if (total >= budget) return `\n\nPeringatan budget mingguan: ${rupiah(total)} / ${rupiah(budget)} (${pct}%).`;
    if (total >= budget * 0.8) return `\n\nInfo budget mingguan: ${rupiah(total)} / ${rupiah(budget)} (${pct}%).`;
    return '';
  }

  async function processAiTurn(
    ctx: { message: { message_id: number }; reply: (t: string) => Promise<unknown>; replyWithDocument: (f: InputFile, o?: { caption?: string }) => Promise<unknown> },
    userText: string,
    image?: ImageInput,
  ): Promise<void> {
    const msgId = ctx.message.message_id;
    const seenKey = `seen_msg_${cfg.allowedUserId}_${msgId}`;
    if ((await cfg.store.getMeta(seenKey)) === '1' || (await cfg.store.hasBatch(cfg.allowedUserId, msgId))) {
      return;
    }
    await cfg.store.setMeta(seenKey, '1');

    const now = getNow();
    const today = wibDate(now);
    const nowTime = wibTime(now);

    if (!image) {
      if (/^jam berapa(\s+sekarang)?\??$/i.test(userText)) {
        const reply = `Sekarang jam ${nowTime} WIB.`;
        const history = await loadHistory(cfg.store, cfg.allowedUserId);
        await saveHistory(cfg.store, cfg.allowedUserId, history, userText, reply);
        await ctx.reply(reply);
        return;
      }
      const fast = tryFastExpense(userText, today);
      if (fast) {
        await cfg.store.addExpenses(cfg.allowedUserId, msgId, [fast]);
        const prefix =
          fast.kind === 'income'
            ? 'Oke, pemasukan dicatat.'
            : fast.category === 'Makanan'
              ? 'You Holy Big Fat Ass, sudah aku catat.'
              : 'Oke, sudah aku catat.';
        const alert = fast.kind === 'income' ? savingSuggestion(fast.amount) : await checkBudgetAlert(today);
        const reply = `${prefix}\n\nTercatat:\n- ${fast.item} ${rupiah(fast.amount)} (${fast.category}, ${fast.date})${alert}`;
        const history = await loadHistory(cfg.store, cfg.allowedUserId);
        await saveHistory(cfg.store, cfg.allowedUserId, history, userText, prefix);
        await ctx.reply(reply);
        return;
      }
    }

    const from = addDays(today, -6);

    const [weekRows, todayRows, recentRows, history, memories] = await Promise.all([
      cfg.store.listExpenses(cfg.allowedUserId, from, today),
      cfg.store.listExpenses(cfg.allowedUserId, today, today),
      cfg.store.listRecent(cfg.allowedUserId, 10),
      loadHistory(cfg.store, cfg.allowedUserId),
      loadStringList(cfg.store, `memories_${cfg.allowedUserId}`, MAX_MEMORIES),
    ]);

    const weekSummary = weekText(summarize(weekRows, from, today));
    const todayItems = todayText(todayRows, today);
    const weekIncome = weekRows.filter((r) => r.kind === 'income').reduce((s, r) => s + r.amount, 0);
    const weekExpense = weekRows.filter((r) => r.kind !== 'income').reduce((s, r) => s + r.amount, 0);
    const weeklyIncomeRef = weekIncome > 0 ? weekIncome : WEEKLY_INCOME;
    const financeSummary = [
      `- Pemasukan mingguan acuan: ${rupiah(WEEKLY_INCOME)} (tercatat 7 hari terakhir: ${rupiah(weekIncome)})`,
      `- Target tabungan per minggu: ${rupiah(SAVING_TARGET)}`,
      `- Batas belanja mingguan setelah nabung: ${rupiah(WEEKLY_INCOME - SAVING_TARGET)}`,
      `- Total pengeluaran 7 hari terakhir: ${rupiah(weekExpense)}`,
      `- Sisa uang dari pemasukan 7 hari terakhir: ${rupiah(weeklyIncomeRef - weekExpense)}`,
      `- Sisa jatah belanja sebelum ganggu target nabung: ${rupiah(WEEKLY_INCOME - SAVING_TARGET - weekExpense)}`,
    ].join('\n');
    const recentItems = recentRows
      .filter((r) => r.date !== today)
      .map((r) => `- ${r.date}: ${r.kind === 'income' ? '+' : ''}${r.item} ${rupiah(r.amount)} (${r.category})`)
      .join('\n');

    const result = await analyze({
      personaPrompt: cfg.personaPrompt,
      userText,
      today,
      nowTime,
      weekSummary,
      todayItems,
      financeSummary,
      recentItems,
      memories,
      history,
      image,
      geminiApiKey: cfg.geminiApiKey,
      geminiModel: cfg.geminiModel,
      openrouterApiKey: cfg.openrouterApiKey,
    });

    if (!result) {
      await ctx.reply(
        image
          ? 'Foto belum bisa kubaca sekarang (Gemini lagi limit atau gambar kurang jelas). Kirim teks saja dulu ya.'
          : 'Lagi susah nyambung ke layanan catatan sekarang. Coba kirim ulang sebentar lagi, atau pakai /today dan /report dulu.',
      );
      return;
    }

    await Promise.all([
      saveHistory(cfg.store, cfg.allowedUserId, history, userText, result.reply),
      saveMemories(cfg.store, cfg.allowedUserId, memories, result.newMemories ?? []),
    ]);

    if (result.intent === 'expense' && result.expenses.length > 0) {
      await cfg.store.addExpenses(cfg.allowedUserId, msgId, result.expenses);
      const saved = result.expenses.map((e) => `- ${e.kind === 'income' ? '+' : ''}${e.item} ${rupiah(e.amount)} (${e.category}, ${e.date})`).join('\n');
      const totalIncome = result.expenses.filter((e) => e.kind === 'income').reduce((s, e) => s + e.amount, 0);
      const alert =
        (result.expenses.some((e) => e.kind !== 'income') ? await checkBudgetAlert(today) : '') +
        savingSuggestion(totalIncome);
      await ctx.reply(`${result.reply}\n\nTercatat:\n${saved}${alert}`);
      return;
    }

    if (result.intent === 'report') {
      const range = result.reportRange ?? { from, to: today };
      await sendWeeklyBundle(
        (t) => ctx.reply(t),
        (f, c) => ctx.replyWithDocument(f, c ? { caption: c } : undefined),
        cfg.store,
        cfg.allowedUserId,
        range,
        result.reply,
      );
      return;
    }

    await ctx.reply(result.reply);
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
