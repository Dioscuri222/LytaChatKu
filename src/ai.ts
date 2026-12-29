import { GoogleGenAI } from '@google/genai';
import { CATEGORIES, firstValid, pickFreeModels, type AiResult, type Provider } from './parse.ts';

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';
const OPENROUTER_RETRIES = 3;
const FETCH_TIMEOUT_MS = 20_000;

export type ChatTurn = { role: 'user' | 'assistant'; text: string };
export type ImageInput = { dataBase64: string; mimeType: string };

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
  "reportRange": { "from": "YYYY-MM-DD", "to": "YYYY-MM-DD" },
  "newMemories": ["fakta stabil tanpa angka/transaksi (maks 120 char)"],
  "forgetMemories": ["kata kunci memori lama yang ingin dihapus"]
}
Panduan:
- "expense": catat transaksi (teks/foto struk; abaikan baris total/selisih, ubah rb/k/jt ke integer rupiah, tanggal default hari ini). Pilih "kind" tepat:
  - "expense": belanja dari uang mingguan/harian.
  - "income": pemasukan uang baru.
  - "saving_in": setor/sisihkan uang ke tabungan.
  - "saving_out": belanja atau penarikan yang dipotong dari tabungan (contoh: "beli meja 145k potong dari tabungan" -> saving_out, BUKAN expense).
- "report": permintaan laporan, export Google Keep/.txt/.csv, atau grafik/HTML (isi "reportRange" hanya jika user sebut rentang tanggal khusus).
- "chat": pertanyaan jam/data/obrolan biasa (expenses: []).
- Lokasi user: Yogyakarta (Jogja), Indonesia (iklim tropis, bukan musim dingin/salju). Jangan mengarang kondisi cuaca saat ini kecuali user menyebutnya.
- Jika user minta rekomendasi makan, beri 2-3 opsi menu Indonesia/lokal Jogja yang pas dengan sisa uang minggu ini.
- Hindari kata "kas" dan "periode" di balasan; gunakan bahasa natural seperti "uang", "sisa uang", atau "minggu ini".
- Gaya tsundere HANYA di nada bicara. WAJIB langsung jawab, hitung akurat, dan bantu dalam 1 balasan. DILARANG menolak membantu, menyuruh user hitung sendiri, atau menyuruh cek dompet sendiri.
- Jika user menyebut transaksi sekaligus bertanya sisa, tetap pakai "intent": "expense", catat itemnya, dan jawab hitungannya di "reply".
- Jika user mencatat pemasukan dan target tabungan mingguan (Rp120.000) belum tercapai, selipkan saran nabung yang natural dan fleksibel langsung di "reply" — jangan selalu mematok persen tetap (seperti selalu 50% atau 24%); sesuaikan dengan sisa target, pengeluaran minggu ini, sisa uang, dan sisa hari menuju Minggu.
- Gunakan HANYA angka dari "Keuangan minggu ini" dan catatan di konteks; jangan pernah mengarang angka.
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

Keuangan minggu ini (Senin-Minggu):
${params.financeSummary?.trim() || '(belum ada)'}
${params.weekSummary}

Hari ini (${params.today}):
${params.todayItems}

Riwayat sebelumnya:
${params.recentItems?.trim() || '(belum ada)'}

Obrolan terakhir:
${historyBlock}

Waktu: ${params.today} ${params.nowTime} WIB
Pesan user:
${params.userText}`;
}

let cachedFreeModels: { ids: string[]; fetchedAt: number } | null = null;

async function fetchOpenRouterFreeModels(apiKey: string): Promise<string[]> {
  const now = Date.now();
  if (cachedFreeModels && now - cachedFreeModels.fetchedAt < 10 * 60_000 && cachedFreeModels.ids.length > 0) {
    return pickFreeModels(cachedFreeModels.ids.map((id) => ({ id })), OPENROUTER_RETRIES);
  }
  const res = await fetch(`${OPENROUTER_BASE}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`openrouter models HTTP ${res.status}`);
  const body = (await res.json()) as { data?: { id: string }[] };
  const allFree = (body.data ?? []).filter((m) => m.id?.endsWith(':free')).map((m) => m.id);
  cachedFreeModels = { ids: allFree, fetchedAt: now };
  return pickFreeModels(allFree.map((id) => ({ id })), OPENROUTER_RETRIES);
}

async function callOpenRouter(apiKey: string, model: string, system: string, userInput: string): Promise<string> {
  const res = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'X-Title': 'MyChat',
    },
    body: JSON.stringify({
      model,
      max_tokens: 512,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userInput },
      ],
    }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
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
}): Promise<AiResult | null> {
  const system = buildStaticSystemInstruction(params.personaPrompt);
  const dynamicText = buildDynamicUserInput(params);
  const model = params.geminiModel?.trim() || DEFAULT_GEMINI_MODEL;

  if (params.geminiApiKey) {
    const ai = new GoogleGenAI({ apiKey: params.geminiApiKey });
    const input = params.image
      ? [
          { type: 'text' as const, text: dynamicText },
          { type: 'image' as const, data: params.image.dataBase64, mime_type: params.image.mimeType },
        ]
      : dynamicText;

    const primary = await firstValid(
      [
        {
          name: `gemini:${model}`,
          run: async () => {
            const interaction = await ai.interactions.create({
              model,
              input,
              system_instruction: system,
              store: false,
              generation_config: { max_output_tokens: 320 },
              response_format: {
                type: 'text',
                mime_type: 'application/json',
                schema: RESPONSE_SCHEMA,
              },
            });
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

  // OpenRouter :free text models cannot inspect images for OCR.
  if (params.image || !params.openrouterApiKey) return null;

  try {
    const freeModels = await fetchOpenRouterFreeModels(params.openrouterApiKey);
    const fallbacks: Provider[] = freeModels.map((freeModel) => ({
      name: `openrouter:${freeModel}`,
      run: () => callOpenRouter(params.openrouterApiKey!, freeModel, system, dynamicText),
    }));
    return firstValid(fallbacks, params.today);
  } catch (err) {
    console.warn(`[ai] openrouter model list failed: ${(err as Error).message}`);
    return null;
  }
}
