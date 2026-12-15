export const CATEGORIES = ['Makanan', 'Minuman', 'Transportasi', 'Belanja', 'Tagihan', 'Hiburan', 'Kesehatan', 'Lainnya'] as const;
export type Category = (typeof CATEGORIES)[number];
export type EntryKind = 'expense' | 'income';
export type Expense = { item: string; amount: number; category: Category; date: string; kind?: EntryKind };
export type DateRange = { from: string; to: string };
export type AiResult = { intent: 'expense' | 'report' | 'chat'; reply: string; expenses: Expense[]; reportRange?: DateRange; newMemories?: string[] };
export type Provider = { name: string; run: () => Promise<string> };

const MULTIPLIER: Record<string, number> = { rb: 1e3, ribu: 1e3, k: 1e3, jt: 1e6, juta: 1e6 };

/** Rupiah amount from a number or text like "25rb", "1,5jt", "Rp 25.000". Null when not a positive amount. */
export function parseAmount(value: unknown): number | null {
  let n: number;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string') {
    const m = value.toLowerCase().replace(/rp\.?|\s/g, '').match(/^(\d[\d.,]*)(rb|ribu|k|jt|juta)?$/);
    if (!m) return null;
    const [, digits, unit] = m;
    if (unit) n = Number(digits.replace(',', '.')) * MULTIPLIER[unit];
    else if (/^\d{1,3}([.,]\d{3})+$/.test(digits)) n = Number(digits.replace(/[.,]/g, ''));
    else n = Number(digits.replace(',', '.'));
  } else {
    return null;
  }
  return Number.isFinite(n) && n >= 1 ? Math.round(n) : null;
}

export function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isIsoDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/** Validates model output at the trust boundary. Any bad amount rejects the whole result so the next model gets a try. */
export function normalizeAiResult(raw: unknown, today: string): AiResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const reply = str(r.reply, 1500);
  if (!reply) return null;

  const expenses: Expense[] = [];
  for (const e of Array.isArray(r.expenses) ? r.expenses : []) {
    const item = str(e?.item, 100);
    const amount = parseAmount(e?.amount);
    if (!item || amount === null) return null;
    const category = CATEGORIES.includes(e.category) ? (e.category as Category) : 'Lainnya';
    const date = isIsoDate(e.date) && e.date <= today ? e.date : today;
    const kind: EntryKind = e.kind === 'income' ? 'income' : 'expense';
    expenses.push({ item, amount, category, date, kind });
  }

  let intent: AiResult['intent'] = r.intent === 'expense' || r.intent === 'report' ? r.intent : 'chat';
  if (intent === 'expense' && expenses.length === 0) intent = 'chat';

  const rr = r.reportRange as Record<string, unknown> | undefined;
  const reportRange =
    intent === 'report' && rr && isIsoDate(rr.from) && isIsoDate(rr.to) && rr.from <= rr.to
      ? { from: rr.from, to: rr.to }
      : undefined;

  const newMemories = Array.isArray(r.newMemories)
    ? r.newMemories.map((m) => str(m, 120)).filter(Boolean).slice(0, 3)
    : [];

  return {
    intent,
    reply,
    expenses: intent === 'expense' ? expenses : [],
    ...(reportRange ? { reportRange } : {}),
    ...(newMemories.length > 0 ? { newMemories } : {}),
  };
}

export function pickFreeModels(models: { id: string }[], count: number, random = Math.random): string[] {
  const ids = models.map((m) => m.id).filter((id) => id.endsWith(':free'));
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids.slice(0, count);
}

export async function firstValid(providers: Provider[], today: string): Promise<AiResult | null> {
  for (const p of providers) {
    try {
      const result = normalizeAiResult(extractJson(await p.run()), today);
      if (result) return result;
      console.warn(`[ai] ${p.name}: invalid JSON, trying next`);
    } catch (err) {
      console.warn(`[ai] ${p.name}: ${(err as Error).message}`);
    }
  }
  return null;
}

/** PERSONA.md stays the single place to edit Lyta: the prompt is the ```text block under section 5. */
export function loadPersonaPrompt(markdown: string): string {
  const m = markdown.match(/## 5\.[^\n]*\n+```text\n([\s\S]*?)```/);
  if (!m) throw new Error('PERSONA.md: section 5 ```text block not found');
  return m[1].trim();
}

export function categorizeItem(item: string): Category {
  const s = item.toLowerCase();
  if (/kopi|coffee|susu|matcha|ocha|tea|teh|aqua|cola|boba|minum|jus|es /.test(s)) return 'Minuman';
  if (/makan|nasi|bakso|mie|ayam|pukis|roti|snack|gorengan|soto|sate|lauk|orak/.test(s)) return 'Makanan';
  if (/bensin|parkir|gojek|grab|ojek|bengkel|servis|cuci motor|tol|kereta|bus/.test(s)) return 'Transportasi';
  if (/token|listrik|wifi|internet|pulsa|kuota|air|tagihan|paket/.test(s)) return 'Tagihan';
  if (/sabun|shampo|odol|skincare|baju|celana|beli|belanja|sepatu|sandal|helm/.test(s)) return 'Belanja';
  if (/obat|vitamin|dokter|klinik|apotek|masker/.test(s)) return 'Kesehatan';
  if (/nonton|bioskop|game|spotify|netflix/.test(s)) return 'Hiburan';
  return 'Lainnya';
}

const AMOUNT_TOKEN = /\d+(?:[.,]\d+)?\s*(?:rb|ribu|k|jt|juta)/i;
const SKIP_FAST_WORDS = /\b(kemarin|besok|lusa|tadi|minggu|bulan|tahun|dan|sama|plus|atau|berapa|kapan|jangan|bukan|tolong|catat|hapus|report|export|nanti|rencana|aku|saya|gue)\b|budget/i;

/** Zero-token fast parser for clear short 1-3 word entries like "kopi 25rb", "15k makan siang", or "+100rb". */
export function tryFastExpense(text: string, today: string): Expense | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes('\n') || SKIP_FAST_WORDS.test(trimmed)) return null;

  const plusMatch = trimmed.match(/^\+(\d[\d.,]*(?:\s*(?:rb|ribu|k|jt|juta))?)$/i);
  if (plusMatch) {
    const amount = parseAmount(plusMatch[1]);
    return amount !== null ? { item: 'Pemasukan', amount, category: 'Lainnya', date: today, kind: 'income' } : null;
  }

  const endAmt = trimmed.match(new RegExp(`^([a-zA-Z0-9\\s]{2,40}?)\\s+(${AMOUNT_TOKEN.source})$`, 'i'));
  const startAmt = trimmed.match(new RegExp(`^(${AMOUNT_TOKEN.source})\\s+([a-zA-Z0-9\\s]{2,40})$`, 'i'));
  const rawItem = endAmt ? endAmt[1] : startAmt ? startAmt[2] : null;
  const rawAmt = endAmt ? endAmt[2] : startAmt ? startAmt[1] : null;
  if (!rawItem || !rawAmt) return null;

  const item = rawItem.trim();
  if (item.split(/\s+/).length > 3) return null;
  const amount = parseAmount(rawAmt);
  if (!item || amount === null) return null;
  return { item, amount, category: categorizeItem(item), date: today };
}
