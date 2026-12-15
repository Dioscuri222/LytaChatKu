import { GoogleGenAI } from '@google/genai';
import { readFileSync } from 'node:fs';
import { CATEGORIES, firstValid, loadPersonaPrompt, pickFreeModels, type AiResult, type Provider } from './parse.ts';

const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';
const OPENROUTER_RETRIES = 3;
const FETCH_TIMEOUT_MS = 20_000;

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
        },
        required: ['item', 'amount', 'category', 'date'],
      },
    },
  },
  required: ['intent', 'reply', 'expenses'],
} as const;

let cachedPersona: string | null = null;
function personaPrompt(): string {
  if (!cachedPersona) {
    cachedPersona = loadPersonaPrompt(readFileSync(new URL('../PERSONA.md', import.meta.url), 'utf8'));
  }
  return cachedPersona;
}

export function buildSystemInstruction(today: string, weekSummary: string): string {
  return `${personaPrompt()}

Konteks hari ini (WIB): ${today}
Ringkasan pengeluaran 7 hari terakhir user:
${weekSummary}

Aturan output WAJIB (hanya JSON valid, tanpa markdown fence):
{
  "intent": "expense" | "report" | "chat",
  "reply": "balasan singkat khas Lyta",
  "expenses": [{ "item": "nama item", "amount": 25000, "category": "${CATEGORIES.join('|')}", "date": "YYYY-MM-DD" }]
}
Panduan:
- Pilih "expense" jika user mencatat pengeluaran (ekstrak semua item, konversi rb/k/jt ke integer rupiah, tanggal default ${today}).
- Pilih "report" jika user meminta laporan mingguan, rekap, file CSV, atau grafik/HTML pengeluaran.
- Pilih "chat" untuk pertanyaan pengeluaran (jawab pakai ringkasan di atas) atau obrolan biasa (expenses: []).`;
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

async function callOpenRouter(apiKey: string, model: string, system: string, userText: string): Promise<string> {
  const res = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'X-Title': 'MyChat',
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userText },
      ],
    }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return body.choices?.[0]?.message?.content ?? '';
}

export async function analyzeMessage(params: {
  userText: string;
  today: string;
  weekSummary: string;
  geminiApiKey?: string;
  openrouterApiKey?: string;
}): Promise<AiResult | null> {
  const system = buildSystemInstruction(params.today, params.weekSummary);

  if (params.geminiApiKey) {
    const ai = new GoogleGenAI({ apiKey: params.geminiApiKey });
    const primary = await firstValid(
      [
        {
          name: `gemini:${GEMINI_MODEL}`,
          run: async () => {
            const interaction = await ai.interactions.create({
              model: GEMINI_MODEL,
              input: params.userText,
              system_instruction: system,
              store: false,
              response_format: {
                type: 'text',
                mime_type: 'application/json',
                schema: RESPONSE_SCHEMA,
              },
            });
            return interaction.output_text ?? '';
          },
        },
      ],
      params.today,
    );
    if (primary) return primary;
  }

  if (!params.openrouterApiKey) return null;

  try {
    const freeModels = await fetchOpenRouterFreeModels(params.openrouterApiKey);
    const fallbacks: Provider[] = freeModels.map((model) => ({
      name: `openrouter:${model}`,
      run: () => callOpenRouter(params.openrouterApiKey!, model, system, params.userText),
    }));
    return firstValid(fallbacks, params.today);
  } catch (err) {
    console.warn(`[ai] openrouter model list failed: ${(err as Error).message}`);
    return null;
  }
}
