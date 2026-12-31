import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Update, UserFromGetMe } from 'grammy/types';
import { openDb, sqliteStore } from '../src/db.ts';
import { createBot } from '../src/handlers.ts';
import worker from '../src/worker.ts';

const BOT_INFO: UserFromGetMe = {
  id: 999,
  is_bot: true,
  first_name: 'Lyta',
  username: 'Lyta_ku_bot',
  can_join_groups: false,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
};

const USER_ID = 42;
const FIXED_NOW = new Date('2026-12-15T11:33:00Z'); // 18:33 WIB

function textUpdate(updateId: number, messageId: number, text: string, userId = USER_ID): Update {
  const cmdLen = text.startsWith('/') ? text.split(' ')[0].length : 0;
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      date: Math.floor(FIXED_NOW.getTime() / 1000),
      chat: { id: userId, type: 'private', first_name: 'Fasya' },
      from: { id: userId, is_bot: false, first_name: 'Fasya' },
      text,
      ...(cmdLen > 0 ? { entities: [{ type: 'bot_command', offset: 0, length: cmdLen }] } : {}),
    },
  };
}

function photoUpdate(updateId: number, messageId: number, caption?: string): Update {
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      date: Math.floor(FIXED_NOW.getTime() / 1000),
      chat: { id: USER_ID, type: 'private', first_name: 'Fasya' },
      from: { id: USER_ID, is_bot: false, first_name: 'Fasya' },
      photo: [{ file_id: 'small', file_unique_id: 's1', width: 100, height: 100 }, { file_id: 'big', file_unique_id: 'b1', width: 800, height: 600, file_size: 12000 }],
      ...(caption ? { caption } : {}),
    },
  };
}

function harness() {
  const store = sqliteStore(openDb(':memory:'));
  const sent: { method: string; text?: string; filename?: string; content?: string }[] = [];
  const aiCalls: { userText: string; nowTime: string; todayItems: string; recentItems?: string; memories?: string[]; historyLen: number; hasImage: boolean }[] = [];

  const bot = createBot({
    token: '123:test',
    allowedUserId: USER_ID,
    personaPrompt: 'Kamu adalah Lyta.',
    store,
    botInfo: BOT_INFO,
    now: () => FIXED_NOW,
    fetchFile: async () => ({ dataBase64: 'SGVsbG8=', mimeType: 'image/jpeg' }),
    analyze: async (params) => {
      aiCalls.push({
        userText: params.userText,
        nowTime: params.nowTime,
        todayItems: params.todayItems,
        recentItems: params.recentItems,
        memories: params.memories,
        historyLen: params.history?.length ?? 0,
        hasImage: Boolean(params.image),
      });
      if (params.image) {
        return { intent: 'expense', reply: 'Struknya terbaca.', expenses: [{ item: 'Indomaret roti', amount: 18000, category: 'Makanan', date: params.today }] };
      }
      if (params.userText.includes('25k')) {
        return {
          intent: 'expense',
          reply: 'You Holy Big Fat Ass, aku catat ya.',
          expenses: [{ item: 'Makan malam', amount: 25000, category: 'Makanan', date: params.today }],
          newMemories: ['Suka makan ramen malam'],
        };
      }
      if (params.userText.includes('export')) {
        return { intent: 'report', reply: 'Nih laporan Desember.', expenses: [], reportRange: { from: '2026-12-01', to: '2026-12-15' } };
      }
      return { intent: 'chat', reply: `Sekarang ${params.nowTime} WIB.`, expenses: [] };
    },
  });

  bot.api.config.use(async (_prev, method, payload) => {
    const p = payload as Record<string, unknown>;
    if (method === 'sendMessage') sent.push({ method, text: String(p.text ?? '') });
    if (method === 'sendDocument') {
      const doc = p.document as { filename?: string; toRaw?: () => Promise<Uint8Array> | Uint8Array };
      const raw = doc?.toRaw ? await doc.toRaw() : undefined;
      const bytes = raw instanceof Uint8Array ? raw : undefined;
      sent.push({ method, filename: doc?.filename, content: bytes ? new TextDecoder().decode(bytes) : '' });
    }
    return { ok: true, result: { message_id: sent.length } } as never;
  });

  return { bot, store, sent, aiCalls };
}

test('E2E: deduplicates Telegram webhook retries so expense is saved and replied once', async () => {
  const { bot, store, sent, aiCalls } = harness();
  await bot.handleUpdate(textUpdate(1, 500, 'Aku makan malem nanti budgetnya 25k'));
  await bot.handleUpdate(textUpdate(2, 500, 'Aku makan malem nanti budgetnya 25k')); // duplicate retry

  assert.equal(aiCalls.length, 1);
  assert.equal(sent.length, 1);
  const rows = await store.listExpenses(USER_ID, '2026-12-15', '2026-12-15');
  assert.equal(rows.length, 1);
});

test('E2E: ignores unauthorized Telegram users completely', async () => {
  const { bot, sent, aiCalls } = harness();
  await bot.handleUpdate(textUpdate(1, 501, 'kopi 25rb', 99999));
  assert.equal(aiCalls.length, 0);
  assert.equal(sent.length, 0);
});

test('E2E: passes WIB clock, today items, recent items, history and exports custom range', async () => {
  const { bot, store, sent, aiCalls } = harness();
  await store.addExpenses(USER_ID, 10, [{ item: 'Makan Siang', amount: 15000, category: 'Makanan', date: '2026-12-06' }]);
  await bot.handleUpdate(textUpdate(1, 502, 'Aku makan malem nanti budgetnya 25k'));
  await bot.handleUpdate(textUpdate(2, 503, 'gimana pengeluaran hari ini?'));
  await bot.handleUpdate(textUpdate(3, 504, 'bisa export bulan ini ke html?'));

  assert.equal(aiCalls[1].nowTime, '18:33');
  assert.match(aiCalls[1].todayItems, /Makan malam Rp25\.000/);
  assert.match(aiCalls[1].recentItems ?? '', /2026-12-06: Makan Siang/);
  assert.ok(!(aiCalls[1].recentItems ?? '').includes('Makan malam')); // no overlap with todayItems
  assert.deepEqual(aiCalls[1].memories, ['Suka makan ramen malam']);
  assert.equal(aiCalls[1].historyLen, 2);
  assert.match(sent[1].text ?? '', /18:33 WIB/);

  const htmlDoc = sent.find((s) => s.filename?.endsWith('.html'));
  assert.ok(htmlDoc?.content?.includes('Makan Siang'));
  assert.ok(htmlDoc?.content?.includes('Makan malam'));
});

test('E2E: routes natural chat and expenses through AI without template replies', async () => {
  const { bot, store, sent, aiCalls } = harness();
  await bot.handleUpdate(textUpdate(1, 601, 'jam berapa sekarang?'));
  assert.match(sent[0].text ?? '', /18:33 WIB/);

  await bot.handleUpdate(textUpdate(2, 602, 'Aku makan malem nanti budgetnya 25k'));
  assert.match(sent[1].text ?? '', /Makan malam Rp25\.000/);
  assert.equal((await store.listExpenses(USER_ID, '2026-12-15', '2026-12-15')).length, 1);
  assert.equal(aiCalls.length, 2);
});

test('E2E: /export 30 sends Google Keep .txt and /undo works without AI calls', async () => {
  const { bot, store, sent, aiCalls } = harness();
  await store.addExpenses(USER_ID, 20, [{ item: 'Token', amount: 52000, category: 'Tagihan', date: '2026-12-02' }]);
  await bot.handleUpdate(textUpdate(1, 505, '/export 30'));
  const txtDoc = sent.find((s) => s.filename?.endsWith('.txt'));
  assert.ok(txtDoc?.content?.includes('2 Desember Rabu\n52.000 Token\n= 52.000'));

  await bot.handleUpdate(textUpdate(2, 506, '/undo'));
  assert.match(sent.at(-1)?.text ?? '', /Token Rp52\.000/);
  assert.equal(aiCalls.length, 0);
});

test('E2E: photo OCR processes receipt image into expense', async () => {
  const { bot, store, sent, aiCalls } = harness();
  await bot.handleUpdate(photoUpdate(1, 507, 'struk indomaret'));
  assert.equal(aiCalls[0].hasImage, true);
  assert.match(sent[0].text ?? '', /Indomaret roti Rp18\.000/);
  assert.equal((await store.listExpenses(USER_ID, '2026-12-15', '2026-12-15')).length, 1);
});

test('E2E: weekly budget alert, /find, /edit and /del work end-to-end', async () => {
  const { bot, store, sent } = harness();
  await store.addExpenses(USER_ID, 700, [{ item: 'kopi', amount: 85000, category: 'Minuman', date: '2026-12-15' }]);
  await bot.handleUpdate(textUpdate(1, 701, '/budget 100rb'));
  assert.match(sent[0].text ?? '', /Rp100\.000/);

  await bot.handleUpdate(textUpdate(2, 702, 'Aku makan malem nanti budgetnya 25k'));
  assert.match(sent[1].text ?? '', /110%/);

  await bot.handleUpdate(textUpdate(3, 703, '/find kopi'));
  assert.match(sent[2].text ?? '', /#1 .*kopi Rp85\.000/);

  await bot.handleUpdate(textUpdate(4, 704, '/edit 1 30rb'));
  assert.match(sent[3].text ?? '', /Rp30\.000/);

  await bot.handleUpdate(textUpdate(5, 705, '/del 1'));
  assert.match(sent[4].text ?? '', /Dihapus #1/);
  assert.equal((await store.listExpenses(USER_ID, '2026-12-15', '2026-12-15')).length, 1);
});

test('Worker HTTP: /health returns ok and /webhook rejects missing/wrong secret', async () => {
  const env = {
    DB: { prepare: () => ({ bind: () => ({}), run: async () => ({}), all: async () => ({ results: [] }), first: async () => null }), batch: async () => [] } as never,
    TELEGRAM_BOT_TOKEN: '123:test',
    ALLOWED_TELEGRAM_USER_ID: String(USER_ID),
    TELEGRAM_WEBHOOK_SECRET: 'my-secret',
    LYTA_PERSONA_PROMPT: 'Kamu adalah Lyta.',
  };
  const health = await worker.fetch(new Request('https://example.com/health'), env);
  assert.equal(health.status, 200);
  assert.equal(await health.text(), 'ok');

  const badSecret = await worker.fetch(new Request('https://example.com/webhook', { method: 'POST', body: '{}' }), env);
  assert.equal(badSecret.status, 401);
});

test('E2E: Monday resets weekly income to Rp0 in AI context and saving_out does not reduce weekly cash', async () => {
  const store = sqliteStore(openDb(':memory:'));
  const sent: string[] = [];
  const seenFinance: string[] = [];
  // Seed Sunday income from previous week (2026-12-20)
  await store.addExpenses(USER_ID, 1, [{ item: 'Gaji Minggu Lalu', amount: 500000, category: 'Lainnya', date: '2026-12-20', kind: 'income' }]);

  const monday = new Date('2026-12-21T03:00:00Z'); // 10:00 WIB Monday
  const bot = createBot({
    token: '123:test',
    allowedUserId: USER_ID,
    personaPrompt: 'Kamu adalah Lyta.',
    store,
    botInfo: BOT_INFO,
    now: () => monday,
    analyze: async (params) => {
      seenFinance.push(params.financeSummary ?? '');
      if (params.userText.includes('potong tabungan')) {
        return {
          intent: 'expense',
          reply: 'Oke, meja aku catat dari tabungan.',
          expenses: [{ item: 'meja', amount: 145000, category: 'Belanja', date: params.today, kind: 'saving_out' }],
        };
      }
      return { intent: 'chat', reply: 'Sip.', expenses: [] };
    },
  });
  bot.api.config.use(async (_prev, method, payload) => {
    if (method === 'sendMessage') sent.push(String((payload as Record<string, unknown>).text ?? ''));
    return { ok: true, result: { message_id: sent.length } } as never;
  });

  await bot.handleUpdate(textUpdate(1, 801, 'sisa uang sekarang berapa?'));
  assert.match(seenFinance[0], /Pemasukan minggu ini: Rp0/);
  assert.match(seenFinance[0], /sisa 6 hari menuju Minggu/);
  assert.match(seenFinance[0], /Sisa uang minggu ini: Rp0/);

  await bot.handleUpdate(textUpdate(2, 802, 'beli meja 145k potong tabungan'));
  assert.match(sent[1], /\[Dari Tabungan\] meja Rp145\.000/);

  await bot.handleUpdate(textUpdate(3, 803, 'tabungan berapa?'));
  assert.match(seenFinance[2], /Potong tabungan minggu ini: Rp145\.000/);
  assert.match(seenFinance[2], /Sisa uang minggu ini: Rp0/);
});

test('E2E: chat actions edit/delete with ID guardrail, inline Undo/Potong Tabungan, and /remind', async () => {
  const store = sqliteStore(openDb(':memory:'));
  const sent: { method: string; text?: string; reply_markup?: unknown }[] = [];

  const bot = createBot({
    token: '123:test',
    allowedUserId: USER_ID,
    personaPrompt: 'Kamu adalah Lyta.',
    store,
    botInfo: BOT_INFO,
    now: () => FIXED_NOW,
    analyze: async (params) => {
      if (params.userText.includes('kopi 25rb')) {
        return {
          intent: 'expense',
          reply: 'Oke kucatet.',
          expenses: [{ item: 'kopi', amount: 25000, category: 'Minuman', date: params.today }],
        };
      }
      if (params.userText.includes('salah harusnya 18rb')) {
        const m = params.todayItems.match(/#(\d+)/);
        const id = m ? Number(m[1]) : 0;
        return {
          intent: 'chat',
          reply: 'Beres, udah kubenerin.',
          expenses: [],
          actions: [
            { type: 'edit_expense', id, amount: 18000 },
            { type: 'delete_expense', id: 999999 }, // out-of-context ID must be blocked
          ],
        };
      }
      return { intent: 'chat', reply: 'Oke.', expenses: [] };
    },
  });

  bot.api.config.use(async (_prev, method, payload) => {
    const p = payload as Record<string, unknown>;
    if (method === 'sendMessage' || method === 'editMessageText') {
      sent.push({ method, text: String(p.text ?? ''), reply_markup: p.reply_markup });
    }
    return { ok: true, result: { message_id: sent.length } } as never;
  });

  // 1. Add expense -> gets HTML card + inline buttons
  await bot.handleUpdate(textUpdate(1, 901, 'kopi 25rb'));
  const rows1 = await store.listExpenses(USER_ID, '2026-12-15', '2026-12-15');
  assert.equal(rows1.length, 1);
  assert.match(sent[0].text ?? '', /<b>kopi Rp25\.000<\/b>/);

  // 2. Natural chat edit + guardrail check
  await bot.handleUpdate(textUpdate(2, 902, 'eh kopi tadi salah harusnya 18rb'));
  const rows2 = await store.listExpenses(USER_ID, '2026-12-15', '2026-12-15');
  assert.equal(rows2[0].amount, 18000);
  assert.match(sent[1].text ?? '', /<b>Diubah<\/b>/);
  assert.ok(!(sent[1].text ?? '').includes('999999'));

  // 3. Inline button: move to saving_out
  const cbMove: Update = {
    update_id: 3,
    callback_query: {
      id: 'cb1',
      from: { id: USER_ID, is_bot: false, first_name: 'Fasya' },
      chat_instance: 'ci1',
      data: `cb:kind:${rows2[0].id}:saving_out`,
      message: {
        message_id: 1,
        date: Math.floor(FIXED_NOW.getTime() / 1000),
        chat: { id: USER_ID, type: 'private', first_name: 'Fasya' },
        text: 'old',
      },
    },
  };
  await bot.handleUpdate(cbMove);
  const rows3 = await store.listExpenses(USER_ID, '2026-12-15', '2026-12-15');
  assert.equal(rows3[0].kind, 'saving_out');

  // 4. Inline button: Undo batch 901
  const cbUndo: Update = {
    update_id: 4,
    callback_query: {
      id: 'cb2',
      from: { id: USER_ID, is_bot: false, first_name: 'Fasya' },
      chat_instance: 'ci1',
      data: 'cb:undo:901',
      message: {
        message_id: 1,
        date: Math.floor(FIXED_NOW.getTime() / 1000),
        chat: { id: USER_ID, type: 'private', first_name: 'Fasya' },
        text: 'old',
      },
    },
  };
  await bot.handleUpdate(cbUndo);
  assert.equal((await store.listExpenses(USER_ID, '2026-12-15', '2026-12-15')).length, 0);

  // 5. /remind command + audit log verification
  await bot.handleUpdate(textUpdate(5, 905, '/remind off'));
  assert.equal(await store.getMeta(`reminders_enabled_${USER_ID}`), '0');
  await bot.handleUpdate(textUpdate(6, 906, '/remind on'));
  assert.equal(await store.getMeta(`reminders_enabled_${USER_ID}`), '1');

  const logs = await store.listLogs(USER_ID, 10);
  assert.ok(logs.length >= 4); // 2 chat turns + 2 inline callbacks
  assert.ok(logs.some((l) => l.source === 'chat' && l.user_text.includes('kopi 25rb')));
  assert.ok(logs.some((l) => l.source === 'callback' && l.user_text === 'cb:undo:901'));
});
