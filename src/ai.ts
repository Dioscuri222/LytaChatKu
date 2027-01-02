import { GoogleGenAI } from '@google/genai';
import { CATEGORIES, firstValid, pickFreeModels, type AiResult, type Provider } from './parse.ts';

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';
const TOTAL_DEADLINE_MS = 18_000;
const GEMINI_TIMEOUT_MS = 6_000;
const OPENROUTER_MODELS_TIMEOUT_MS = 3_000;
const OPENROUTER_TIMEOUT_MS = 4_500;
const OPENROUTER_RETRIES = 2;
const MIN_REMAINING_MS = 2_500;

export type ChatTurn = { role: 'user' | 'assistant'; text: string };
export type ImageInput = { dataBase64: string; mimeType: string };
export type ReminderSlot = 'monday_reset' | 'lunch' | 'evening';

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  if (ms <= 0) return Promise.reject(new Error(`${label}: deadline exceeded`));
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}: timeout after ${ms}ms`)), ms);
    }),
  ]);
}

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    intent: { type: 'string', enum: ['expense', 'report', 'chat'] },
    reply: { type: 'string', description: 'Balasan singkat khas Lyta dalam bahasa user.' },
    expenses: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          item: { type: 'string' },
          amount: { type: 'integer' },
          category: { type: 'string', enum: [...CATEGORIES] },
          date: { type: 'string', description: 'YYYY-MM-DD' },
          kind: { type: 'string', enum: ['expense', 'income', 'saving_in', 'saving_out'] },
        },
        required: ['item', 'amount', 'category', 'date'],
      },
    },
    actions: {
      type: 'array',
      description: 'Aksi edit/hapus catatan (pakai #id dari konteks), set budget, atau atur reminder (maks 3, [] jika tidak ada).',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['edit_expense', 'delete_expense', 'set_budget', 'set_reminders'] },
          id: { type: 'integer' },
          item: { type: 'string' },
          amount: { type: 'integer' },
          category: { type: 'string', enum: [...CATEGORIES] },
          date: { type: 'string', description: 'YYYY-MM-DD' },
          kind: { type: 'string', enum: ['expense', 'income', 'saving_in', 'saving_out'] },
          enabled: { type: 'boolean' },
          snoozeDate: { type: 'string', description: 'YYYY-MM-DD' },
        },
        required: ['type'],
      },
    },
    reportRange: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'YYYY-MM-DD' },
        to: { type: 'string', description: 'YYYY-MM-DD' },
      },
      required: ['from', 'to'],
    },
    newMemories: {
      type: 'array',
      items: { type: 'string' },
      description: 'Hanya fakta profil/kebiasaan stabil tanpa angka uang/target/transaksi (maks 3, [] jika tidak ada).',
    },
    forgetMemories: {
      type: 'array',
      items: { type: 'string' },
      description: 'Kata kunci singkat untuk menghapus memori lama jika user minta lupa/koreksi (maks 2, [] jika tidak ada).',
    },
  },
  required: ['intent', 'reply', 'expenses'],
} as const;

export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/** 100% static prefix so Gemini implicit caching can reuse it across turns. */
export function buildStaticSystemInstruction(personaPrompt: string): string {
  return `${personaPrompt.trim()}

Aturan output WAJIB (hanya JSON valid, tanpa markdown fence):
{
  "intent": "expense" | "report" | "chat",
  "reply": "balasan singkat khas Lyta",
  "expenses": [{ "item": "nama item", "amount": 25000, "category": "${CATEGORIES.join('|')}", "date": "YYYY-MM-DD", "kind": "expense|income|saving_in|saving_out" }],
  "actions": [{ "type": "edit_expense|delete_expense|set_budget|set_reminders", "id": 12, "amount": 20000 }],
  "reportRange": { "from": "YYYY-MM-DD", "to": "YYYY-MM-DD" },
  "newMemories": ["fakta stabil tanpa angka/transaksi (maks 120 char)"],
  "forgetMemories": ["kata kunci memori lama yang ingin dihapus"]
}
Panduan:
- "expense": catat transaksi baru yang BENAR-BENAR sudah/sedang dilakukan user (teks/foto struk; abaikan baris total/selisih, ubah rb/k/jt ke integer rupiah, tanggal default hari ini). Pilih "kind" tepat:
  - "expense": belanja dari uang mingguan/harian.
  - "income": pemasukan uang baru.
  - "saving_in": setor/sisihkan uang ke tabungan.
  - "saving_out": belanja atau penarikan yang dipotong dari tabungan (contoh: "beli meja 145k potong dari tabungan" -> saving_out, BUKAN expense).
- DILARANG mencatat saran atau pertanyaan ke "expenses": jika user baru bertanya saran (misal "+200rb, masukkan berapa ke tabungan?", "enaknya sisihkan berapa?", "bagusnya beli apa?"), catat HANYA transaksi yang sudah terjadi (misal +200rb saja), JANGAN masukkan nominal saranmu sendiri ke "expenses" sampai user benar-benar bilang sudah setor/beli!
- "actions": gunakan untuk mengubah data yang sudah ada (boleh dikombinasikan dengan "chat" atau "expense"):
  - "edit_expense": ubah catatan yang ID-nya ada di konteks (#id), isi field yang berubah saja (item/amount/category/date/kind).
  - "delete_expense": hapus catatan yang ID-nya ada di konteks (#id). DILARANG mengarang ID.
  - "set_budget": atur budget mingguan (amount dalam rupiah; 0 untuk nonaktifkan).
  - "set_reminders": aktif/nonaktifkan pengingat ("enabled": true/false) atau tunda hari ini ("snoozeDate": "YYYY-MM-DD").
- "report": permintaan laporan, export Google Keep/.txt/.csv, atau grafik/HTML (isi "reportRange" hanya jika user sebut rentang tanggal khusus).
- "chat": pertanyaan jam/data/obrolan biasa atau koreksi via "actions" (expenses: []).
- Ringkas dan anti-duplikasi: jika ada transaksi baru atau "actions", tulis reaksi natural singkat di "reply" tanpa mengulang daftar bullet item+nominal karena sistem otomatis menampilkan kartu ringkasannya di bawah.
- Lokasi user: Yogyakarta (Jogja), Indonesia (iklim tropis, bukan musim dingin/salju). Jangan mengarang kondisi cuaca saat ini kecuali user menyebutnya.
- Jika user minta rekomendasi makan, beri 2-3 opsi menu Indonesia/lokal Jogja yang pas dengan sisa uang minggu ini.
- Hindari kata "kas" dan "periode" di balasan; gunakan bahasa natural seperti "uang", "sisa uang", atau "minggu ini".
- Gaya tsundere HANYA di nada bicara. WAJIB langsung jawab, hitung akurat, dan bantu dalam 1 balasan. DILARANG menolak membantu, menyuruh user hitung sendiri, atau menyuruh cek dompet sendiri.
- Jika user menyebut transaksi sekaligus bertanya sisa, tetap pakai "intent": "expense", catat itemnya, dan jawab hitungannya di "reply".
- Jika user mencatat pemasukan dan target tabungan mingguan (Rp120.000) belum tercapai, selipkan saran nabung yang natural dan fleksibel langsung di "reply" — jangan selalu mematok persen tetap (seperti selalu 50% atau 24%); sesuaikan dengan sisa target, pengeluaran minggu ini, sisa uang, dan sisa hari menuju Minggu.
- Sumber angka TUNGGAL adalah blok "Keuangan minggu ini (ANGKA RESMI D1)" di bagian bawah. DILARANG menyalin angka dari "Obrolan terakhir" karena angka di obrolan lama bisa sudah basi. Jika tebakan/hitungan user berbeda dari angka resmi D1, WAJIB koreksi langsung memakai angka resmi D1 — jangan pernah asal mengiyakan.
- "newMemories": hanya preferensi/kebiasaan stabil tanpa nominal uang, target mingguan, saldo, atau transaksi. Gunakan "forgetMemories" jika user minta melupakan sesuatu.`;
}

/** Dynamic per-turn context placed in the user input after the static system prefix. */
export function buildDynamicUserInput(params: {
  userText: string;
  today: string;
  nowTime: string;
  weekSummary: string;
  todayItems: string;
  financeSummary?: string;
  recentItems?: string;
  memories?: string[];
  history?: ChatTurn[];
}): string {
  const historyBlock =
    params.history && params.history.length > 0
      ? params.history.map((h) => `${h.role === 'user' ? 'User' : 'Lyta'}: ${h.text}`).join('\n')
      : '(belum ada)';
  const memoryBlock =
    params.memories && params.memories.length > 0
      ? params.memories.map((m) => `- ${m}`).join('\n')
      : '(belum ada)';

  return `Fakta stabil:
${memoryBlock}

Riwayat sebelumnya:
${params.recentItems?.trim() || '(belum ada)'}

Obrolan terakhir (hanya konteks alur, JANGAN salin angka dari sini):
${historyBlock}

Hari ini (${params.today}):
${params.todayItems}

Keuangan minggu ini (ANGKA RESMI D1 - SUMBER KEBENARAN UTAMA):
${params.financeSummary?.trim() || '(belum ada)'}
${params.weekSummary}

Waktu: ${params.today} ${params.nowTime} WIB
Pesan user:
${params.userText}`;
}

let cachedFreeModels: { ids: string[]; fetchedAt: number } | null = null;

async function fetchOpenRouterFreeModels(apiKey: string, timeoutMs = OPENROUTER_MODELS_TIMEOUT_MS): Promise<string[]> {
  const now = Date.now();
  if (cachedFreeModels && now - cachedFreeModels.fetchedAt < 10 * 60_000 && cachedFreeModels.ids.length > 0) {
    return pickFreeModels(cachedFreeModels.ids.map((id) => ({ id })), OPENROUTER_RETRIES);
  }
  const res = await fetch(`${OPENROUTER_BASE}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`openrouter models HTTP ${res.status}`);
  const body = (await res.json()) as { data?: { id: string }[] };
  const allFree = (body.data ?? []).filter((m) => m.id?.endsWith(':free')).map((m) => m.id);
  cachedFreeModels = { ids: allFree, fetchedAt: now };
  return pickFreeModels(allFree.map((id) => ({ id })), OPENROUTER_RETRIES);
}

async function callOpenRouter(
  apiKey: string,
  model: string,
  system: string,
  userInput: string,
  timeoutMs = OPENROUTER_TIMEOUT_MS,
  maxTokens = 512,
): Promise<string> {
  const res = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'X-Title': 'MyChat',
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userInput },
      ],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return body.choices?.[0]?.message?.content ?? '';
}

export async function analyzeMessage(params: {
  personaPrompt: string;
  userText: string;
  today: string;
  nowTime: string;
  weekSummary: string;
  todayItems: string;
  financeSummary?: string;
  recentItems?: string;
  memories?: string[];
  history?: ChatTurn[];
  image?: ImageInput;
  geminiApiKey?: string;
  geminiModel?: string;
  openrouterApiKey?: string;
  deadlineMs?: number;
}): Promise<AiResult | null> {
  const deadline = Date.now() + (params.deadlineMs ?? TOTAL_DEADLINE_MS);
  const remaining = () => deadline - Date.now();
  const system = buildStaticSystemInstruction(params.personaPrompt);
  const dynamicText = buildDynamicUserInput(params);
  const model = params.geminiModel?.trim() || DEFAULT_GEMINI_MODEL;

  if (params.geminiApiKey && remaining() >= MIN_REMAINING_MS) {
    const ai = new GoogleGenAI({ apiKey: params.geminiApiKey });
    const input = params.image
      ? [
          { type: 'text' as const, text: dynamicText },
          { type: 'image' as const, data: params.image.dataBase64, mime_type: params.image.mimeType },
        ]
      : dynamicText;

    const geminiBudget = Math.min(GEMINI_TIMEOUT_MS, remaining());
    const primary = await firstValid(
      [
        {
          name: `gemini:${model}`,
          run: async () => {
            const interaction = await withTimeout(
              ai.interactions.create({
                model,
                input,
                system_instruction: system,
                store: false,
                generation_config: { max_output_tokens: 340 },
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: RESPONSE_SCHEMA,
                },
              }),
              geminiBudget,
              `gemini:${model}`,
            );
            const u = (interaction as { usage?: Record<string, unknown> }).usage;
            if (u) {
              console.log(
                `[ai-usage] model=${model} in=${u.total_input_tokens ?? '?'} cached=${u.total_cached_tokens ?? 0} out=${u.total_output_tokens ?? '?'}`,
              );
            }
            return interaction.output_text ?? '';
          },
        },
      ],
      params.today,
    );
    if (primary) return primary;
  }

  // OpenRouter :free text models cannot inspect images for OCR, and skip if deadline nearly reached.
  if (params.image || !params.openrouterApiKey || remaining() < MIN_REMAINING_MS) return null;

  try {
    const listTimeout = Math.min(OPENROUTER_MODELS_TIMEOUT_MS, remaining() - 1_000);
    if (listTimeout < 1_000) return null;
    const freeModels = await fetchOpenRouterFreeModels(params.openrouterApiKey, listTimeout);
    const fallbacks: Provider[] = freeModels.map((freeModel) => ({
      name: `openrouter:${freeModel}`,
      run: async () => {
        const left = remaining();
        if (left < MIN_REMAINING_MS) throw new Error('deadline reached');
        return callOpenRouter(params.openrouterApiKey!, freeModel, system, dynamicText, Math.min(OPENROUTER_TIMEOUT_MS, left));
      },
    }));
    return firstValid(fallbacks, params.today);
  } catch (err) {
    console.warn(`[ai] openrouter model list failed: ${(err as Error).message}`);
    return null;
  }
}

/** Short AI-generated proactive reminder in Lyta's voice (returns null on failure so caller uses fallback). */
export async function generateReminderMessage(params: {
  personaPrompt: string;
  slot: ReminderSlot;
  today: string;
  nowTime: string;
  financeSummary: string;
  reason: string;
  geminiApiKey?: string;
  geminiModel?: string;
  openrouterApiKey?: string;
}): Promise<string | null> {
  const system = `${params.personaPrompt.trim()}

Tugas: tulis 1-2 kalimat pengingat singkat dan natural khas Lyta dalam Bahasa Indonesia (teks biasa tanpa JSON dan tanpa markdown).
Aturan:
- Lokasi user di Yogyakarta (Jogja), Indonesia. Jangan mengarang cuaca.
- Hindari kata "kas" dan "periode"; pakai "uang", "sisa uang", atau "minggu ini".
- Maksimal 220 karakter, langsung ke intinya, tetap hangat/tsundere natural.`;

  const userInput = `Slot: ${params.slot}
Waktu: ${params.today} ${params.nowTime} WIB
Alasan pengingat: ${params.reason}
Ringkasan minggu ini:
${params.financeSummary}`;

  const clean = (s: string) => s.replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, ' ').trim().slice(0, 260);
  const model = params.geminiModel?.trim() || DEFAULT_GEMINI_MODEL;

  if (params.geminiApiKey) {
    try {
      const ai = new GoogleGenAI({ apiKey: params.geminiApiKey });
      const interaction = await withTimeout(
        ai.interactions.create({
          model,
          input: userInput,
          system_instruction: system,
          store: false,
          generation_config: { max_output_tokens: 140 },
        }),
        8_000,
        `gemini-reminder:${model}`,
      );
      const u = (interaction as { usage?: Record<string, unknown> }).usage;
      if (u) {
        console.log(
          `[ai-usage] kind=reminder slot=${params.slot} model=${model} in=${u.total_input_tokens ?? '?'} cached=${u.total_cached_tokens ?? 0} out=${u.total_output_tokens ?? '?'}`,
        );
      }
      const text = clean(interaction.output_text ?? '');
      if (text.length >= 8) return text;
    } catch (err) {
      console.warn(`[ai] reminder gemini failed: ${(err as Error).message}`);
    }
  }

  if (params.openrouterApiKey) {
    try {
      const [freeModel] = await fetchOpenRouterFreeModels(params.openrouterApiKey, 3_000);
      if (freeModel) {
        const text = clean(await callOpenRouter(params.openrouterApiKey, freeModel, system, userInput, 5_000, 160));
        if (text.length >= 8) return text;
      }
    } catch (err) {
      console.warn(`[ai] reminder openrouter failed: ${(err as Error).message}`);
    }
  }

  return null;
}
