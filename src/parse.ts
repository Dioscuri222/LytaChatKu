export const CATEGORIES = ['Makanan', 'Minuman', 'Transportasi', 'Belanja', 'Tagihan', 'Hiburan', 'Kesehatan', 'Lainnya'] as const;
export type Category = (typeof CATEGORIES)[number];
export type EntryKind = 'expense' | 'income' | 'saving_in' | 'saving_out';
export type Expense = { item: string; amount: number; category: Category; date: string; kind?: EntryKind };
export type DateRange = { from: string; to: string };
export type AgentAction =
  | { type: 'edit_expense'; id: number; item?: string; amount?: number; category?: Category; date?: string; kind?: EntryKind }
  | { type: 'delete_expense'; id: number }
  | { type: 'set_budget'; amount: number }
  | { type: 'set_reminders'; enabled?: boolean; snoozeDate?: string };
export type AiResult = {
  intent: 'expense' | 'report' | 'chat';
  reply: string;
  expenses: Expense[];
  actions?: AgentAction[];
  reportRange?: DateRange;
  newMemories?: string[];
  forgetMemories?: string[];
  provider?: string;
};
export type Provider = { name: string; run: () => Promise<string> };

const ENTRY_KINDS = new Set<string>(['expense', 'income', 'saving_in', 'saving_out']);
const TRANSIENT_MEMORY_RE =
  /(rp\.?\s*\d|\b\d+(?:[.,]\d+)?\s*(?:rb|ribu|k|jt|juta)\b|minggu ini|hari ini|kemarin|target tabungan|saldo|pendapatan|pemasukan|baru saja membeli|reset.*senin)/i;

/** Filters out transient numbers, transactions, and server rules so long-term memory stays clean. */
export function isStableMemory(fact: string): boolean {
  const cleaned = fact.trim();
  return cleaned.length >= 6 && !TRANSIENT_MEMORY_RE.test(cleaned);
}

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

function normalizeAction(raw: unknown, today: string): AgentAction | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  const type = a.type;

  if (type === 'delete_expense') {
    const id = Number(a.id);
    return Number.isSafeInteger(id) && id > 0 ? { type: 'delete_expense', id } : null;
  }

  if (type === 'edit_expense') {
    const id = Number(a.id);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const patch: Extract<AgentAction, { type: 'edit_expense' }> = { type: 'edit_expense', id };
    const item = str(a.item, 100);
    if (item) patch.item = item;
    if (a.amount !== undefined && a.amount !== null && a.amount !== '') {
      const amount = parseAmount(a.amount);
      if (amount === null) return null;
      patch.amount = amount;
    }
    if (typeof a.category === 'string' && CATEGORIES.includes(a.category as Category)) {
      patch.category = a.category as Category;
    }
    if (isIsoDate(a.date) && a.date <= today) {
      patch.date = a.date;
    }
    if (typeof a.kind === 'string' && ENTRY_KINDS.has(a.kind)) {
      patch.kind = a.kind as EntryKind;
    }
    const hasChange =
      patch.item !== undefined ||
      patch.amount !== undefined ||
      patch.category !== undefined ||
      patch.date !== undefined ||
      patch.kind !== undefined;
    return hasChange ? patch : null;
  }

  if (type === 'set_budget') {
    if (a.amount === 0 || a.amount === '0') return { type: 'set_budget', amount: 0 };
    const amount = parseAmount(a.amount);
    return amount !== null ? { type: 'set_budget', amount } : null;
  }

  if (type === 'set_reminders') {
    const act: Extract<AgentAction, { type: 'set_reminders' }> = { type: 'set_reminders' };
    if (typeof a.enabled === 'boolean') act.enabled = a.enabled;
    if (isIsoDate(a.snoozeDate)) act.snoozeDate = a.snoozeDate;
    return act.enabled !== undefined || act.snoozeDate !== undefined ? act : null;
  }

  return null;
}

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
    const kind: EntryKind = ENTRY_KINDS.has(e.kind) ? (e.kind as EntryKind) : 'expense';
    expenses.push({ item, amount, category, date, kind });
  }

  const actions = Array.isArray(r.actions)
    ? r.actions.map((a) => normalizeAction(a, today)).filter((a): a is AgentAction => a !== null).slice(0, 3)
    : [];

  let intent: AiResult['intent'] = r.intent === 'expense' || r.intent === 'report' ? r.intent : 'chat';
  if (intent === 'expense' && expenses.length === 0) intent = 'chat';

  const rr = r.reportRange as Record<string, unknown> | undefined;
  const reportRange =
    intent === 'report' && rr && isIsoDate(rr.from) && isIsoDate(rr.to) && rr.from <= rr.to
      ? { from: rr.from, to: rr.to }
      : undefined;

  const newMemories = Array.isArray(r.newMemories)
    ? r.newMemories.map((m) => str(m, 120)).filter(isStableMemory).slice(0, 3)
    : [];

  const forgetMemories = Array.isArray(r.forgetMemories)
    ? r.forgetMemories.map((m) => str(m, 80)).filter((s) => s.length >= 3).slice(0, 2)
    : [];

  return {
    intent,
    reply,
    expenses: intent === 'expense' ? expenses : [],
    ...(actions.length > 0 ? { actions } : {}),
    ...(reportRange ? { reportRange } : {}),
    ...(newMemories.length > 0 ? { newMemories } : {}),
    ...(forgetMemories.length > 0 ? { forgetMemories } : {}),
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
      if (result) return { ...result, provider: p.name };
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

export type FastQueryKind = 'today' | 'balance' | 'savings';

/** Zero-token detector for short status questions answered directly from D1. */
export function tryFastQuery(text: string): FastQueryKind | null {
  const s = text.trim().toLowerCase().replace(/[?.!]+$/g, '');
  if (!s || s.includes('\n') || s.length > 48) return null;
  if (/^(hari ini habis berapa|pengeluaran hari ini|habis berapa hari ini|jajan hari ini)$/.test(s)) return 'today';
  if (/^(sisa uang(?:ku| aku)?(?: sekarang)?(?: berapa)?|uang(?:ku| aku)? sekarang(?: berapa)?|saldo(?: sekarang| minggu ini)?(?: berapa)?|status minggu ini|sisa kas(?: minggu ini)?(?: berapa)?)$/.test(s)) {
    return 'balance';
  }
  if (/^(tabungan(?:ku| aku)?(?: sekarang)?(?: berapa)?|sisa target nabung(?: berapa)?|progres nabung(?: berapa)?|target nabung(?: sekarang)?)$/.test(s)) {
    return 'savings';
  }
  return null;
}

/** Zero-token fast parser for clear short entries: expense, income (+100rb / dapat 150rb), saving_in (nabung 60rb), saving_out (beli meja 145k potong tabungan). */
export function tryFastExpense(text: string, today: string): Expense | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes('\n') || SKIP_FAST_WORDS.test(trimmed)) return null;

  // "+100rb" or "+150k gaji"
  const plusMatch = trimmed.match(/^\+(\d[\d.,]*(?:\s*(?:rb|ribu|k|jt|juta))?)(?:\s+([a-zA-Z0-9\s]{2,30}))?$/i);
  if (plusMatch) {
    const amount = parseAmount(plusMatch[1]);
    if (amount === null) return null;
    const item = plusMatch[2]?.trim() || 'Pemasukan';
    return { item, amount, category: 'Lainnya', date: today, kind: 'income' };
  }

  // "dapat 150rb" / "pemasukan 200rb"
  const incMatch = trimmed.match(/^(?:dapat|dapet|pemasukan|income|gaji)\s+(\d[\d.,]*(?:\s*(?:rb|ribu|k|jt|juta))?)(?:\s+([a-zA-Z0-9\s]{2,30}))?$/i);
  if (incMatch) {
    const amount = parseAmount(incMatch[1]);
    if (amount === null) return null;
    const item = incMatch[2]?.trim() || 'Pemasukan';
    return { item, amount, category: 'Lainnya', date: today, kind: 'income' };
  }

  // "nabung 60rb" / "tabung 120k" / "sisihkan 50rb" / "setor tabungan 60rb"
  const saveInMatch = trimmed.match(/^(?:nabung|tabung|sisihkan|setor\s+tabungan)\s+(\d[\d.,]*(?:\s*(?:rb|ribu|k|jt|juta))?)$/i);
  if (saveInMatch) {
    const amount = parseAmount(saveInMatch[1]);
    return amount !== null ? { item: 'Tabungan', amount, category: 'Lainnya', date: today, kind: 'saving_in' } : null;
  }

  // "beli meja 145k potong tabungan" / "meja 145rb dari tabungan" / "ambil tabungan 50rb"
  const saveOutTail = trimmed.match(new RegExp(`^([a-zA-Z0-9\\s]{2,40}?)\\s+(${AMOUNT_TOKEN.source})\\s+(?:potong|dari|pakai)\\s+(?:uang\\s+)?tabungan$`, 'i'));
  if (saveOutTail) {
    const item = saveOutTail[1].trim();
    const amount = parseAmount(saveOutTail[2]);
    return item && amount !== null ? { item, amount, category: categorizeItem(item), date: today, kind: 'saving_out' } : null;
  }
  const saveOutTake = trimmed.match(new RegExp(`^(?:ambil|tarik|potong)\\s+(?:uang\\s+)?tabungan\\s+(${AMOUNT_TOKEN.source})(?:\\s+(?:buat|untuk|karna|karena)\\s+([a-zA-Z0-9\\s]{2,30}))?$`, 'i'));
  if (saveOutTake) {
    const amount = parseAmount(saveOutTake[1]);
    const item = saveOutTake[2]?.trim() || 'Ambil tabungan';
    return amount !== null ? { item, amount, category: categorizeItem(item), date: today, kind: 'saving_out' } : null;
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
