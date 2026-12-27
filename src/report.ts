import type { Row } from './db.ts';
import { addDays } from './time.ts';

export type CategoryTotal = { category: string; total: number };
export type DayTotal = { date: string; total: number };
export type Summary = {
  from: string;
  to: string;
  total: number;
  count: number;
  byCategory: CategoryTotal[];
  byDay: DayTotal[];
};

const idDate = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

export function rupiah(amount: number): string {
  return `Rp${Math.round(amount).toLocaleString('id-ID')}`;
}

export function summarize(rows: Row[], from: string, to: string): Summary {
  const categoryTotals = new Map<string, number>();
  const dayTotals = new Map<string, number>();
  for (let date = from; date <= to; date = addDays(date, 1)) dayTotals.set(date, 0);

  let total = 0;
  let count = 0;
  for (const row of rows) {
    if (row.kind && row.kind !== 'expense') continue;
    if (row.date < from || row.date > to) continue;
    total += row.amount;
    count += 1;
    categoryTotals.set(row.category, (categoryTotals.get(row.category) ?? 0) + row.amount);
    if (dayTotals.has(row.date)) dayTotals.set(row.date, (dayTotals.get(row.date) ?? 0) + row.amount);
  }

  const byCategory = [...categoryTotals.entries()]
    .map(([category, amount]) => ({ category, total: amount }))
    .sort((a, b) => b.total - a.total || a.category.localeCompare(b.category, 'id'));

  return {
    from,
    to,
    total,
    count,
    byCategory,
    byDay: [...dayTotals.entries()].map(([date, amount]) => ({ date, total: amount })),
  };
}

export function weekText(summary: Summary): string {
  if (summary.count === 0) return 'Belum ada catatan minggu ini.';
  const categories = summary.byCategory.map(({ category, total }) => {
    const share = Math.round((total / summary.total) * 100);
    return `${category}: ${rupiah(total)} (${share}%)`;
  });
  return [`Total: ${rupiah(summary.total)} (${summary.count} catatan)`, ...categories].join('\n');
}

export function todayText(rows: Row[], date: string): string {
  const today = rows.filter((row) => row.date === date && (!row.kind || row.kind === 'expense'));
  if (today.length === 0) return 'Belum ada catatan hari ini.';
  const total = today.reduce((sum, row) => sum + row.amount, 0);
  const items = today.map((row) => `${row.item} ${rupiah(row.amount)} (${row.category})`);
  return [`Total hari ini: ${rupiah(total)}`, ...items].join('\n');
}

export function defaultNote(summary: Summary): string {
  if (summary.count === 0) return 'Minggu ini belum ada yang tercatat. Jangan lupa nyatet, ya. Mulai saja dari kopi 25rb.';
  const top = summary.byCategory[0];
  return `Minggu ini paling banyak buat ${top.category}, ${rupiah(top.total)}. Cek bareng-bareng, ya.`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

function dateLabel(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? date : idDate.format(parsed);
}

function csvField(value: string): string {
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(rows: Row[]): string {
  const lines = [
    'tanggal,item,kategori,nominal',
    ...rows.map((row) => [row.date, row.item, row.category, String(row.amount)].map(csvField).join(',')),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

const keepDateFmt = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric',
  month: 'long',
  weekday: 'long',
  timeZone: 'UTC',
});

function keepDateHeader(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  const parts = keepDateFmt.formatToParts(parsed);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('day')} ${get('month')} ${get('weekday')}`.trim();
}

/** Formats expenses newest-day-first so it can be pasted straight into Google Keep. */
export function toKeepText(rows: Row[]): string {
  if (rows.length === 0) return 'Belum ada catatan.';
  const byDate = new Map<string, Row[]>();
  for (const r of rows) {
    const list = byDate.get(r.date) ?? [];
    list.push(r);
    byDate.set(r.date, list);
  }
  const hasIncome = rows.some((r) => r.kind === 'income');
  const ascDates = [...byDate.keys()].sort((a, b) => a.localeCompare(b));
  const blocks = new Map<string, string>();
  let balance = 0;

  for (const date of ascDates) {
    const items = byDate.get(date)!;
    const incomes = items.filter((r) => r.kind === 'income');
    const expenses = items.filter((r) => !r.kind || r.kind === 'expense');
    const savingIns = items.filter((r) => r.kind === 'saving_in');
    const savingOuts = items.filter((r) => r.kind === 'saving_out');
    const dayIncome = incomes.reduce((s, r) => s + r.amount, 0);
    const dayCashOut =
      expenses.reduce((s, r) => s + r.amount, 0) + savingIns.reduce((s, r) => s + r.amount, 0);
    const available = balance + dayIncome;
    const closing = available - dayCashOut;
    balance = closing;

    const lines = [
      keepDateHeader(date),
      ...incomes.map((r) =>
        r.item === 'Pemasukan'
          ? `+${Math.round(r.amount).toLocaleString('id-ID')}`
          : `+${Math.round(r.amount).toLocaleString('id-ID')} ${r.item}`,
      ),
      ...expenses.map((r) => `${Math.round(r.amount).toLocaleString('id-ID')} ${r.item}`),
      ...savingIns.map((r) => `${Math.round(r.amount).toLocaleString('id-ID')} [Ke Tabungan] ${r.item}`),
      ...savingOuts.map((r) => `[Dari Tabungan] ${Math.round(r.amount).toLocaleString('id-ID')} ${r.item}`),
      ...(hasIncome
        ? [
            `= ${Math.round(dayCashOut).toLocaleString('id-ID')} - ${Math.round(available).toLocaleString('id-ID')}`,
            `= ${Math.round(closing).toLocaleString('id-ID')}`,
          ]
        : [`= ${Math.round(dayCashOut).toLocaleString('id-ID')}`]),
    ];
    blocks.set(date, lines.join('\n'));
  }

  return [...ascDates].reverse().map((d) => blocks.get(d)!).join('\n\n');
}

export function toHtml(summary: Summary, rows: Row[], note: string): string {
  const hasRows = summary.count > 0 && rows.length > 0;
  const topCategory = summary.byCategory[0]?.category;
  const categoryMax = Math.max(1, ...summary.byCategory.map((item) => item.total));
  const dayMax = Math.max(1, ...summary.byDay.map((item) => item.total));

  const categoryChart = hasRows
    ? `<ol class="category-chart" aria-label="Pengeluaran berdasarkan kategori">${summary.byCategory.map((item, index) => {
      const width = Math.max(2, (item.total / categoryMax) * 100);
      const className = index === 0 ? 'bar top' : 'bar';
      return `<li class="category-row"><div class="category-label"><span>${escapeHtml(item.category)}</span><strong>${rupiah(item.total)}</strong></div><div class="track"><span class="${className}" style="width:${width.toFixed(2)}%" aria-hidden="true"></span></div></li>`;
    }).join('')}</ol>`
    : '<p class="chart-empty">Belum ada data kategori.</p>';

  const dailyChart = hasRows
    ? `<ol class="daily-chart" aria-label="Pengeluaran harian selama tujuh hari">${summary.byDay.map((item) => {
      const height = item.total === 0 ? 0 : Math.max(5, (item.total / dayMax) * 100);
      return `<li class="day-column" aria-label="${escapeHtml(dateLabel(item.date))}: ${rupiah(item.total)}"><span class="day-amount">${item.total ? rupiah(item.total) : 'Rp0'}</span><span class="day-track"><span class="day-bar" style="height:${height.toFixed(2)}%" aria-hidden="true"></span></span><span class="day-label">${escapeHtml(dateLabel(item.date))}</span></li>`;
    }).join('')}</ol>`
    : '<p class="chart-empty">Belum ada data harian.</p>';

  const expenseRows = rows.filter((row) => (!row.kind || row.kind === 'expense') && row.date >= summary.from && row.date <= summary.to);
  const transactionRows = hasRows
    ? expenseRows.map((row) =>
      `<tr><td>${escapeHtml(dateLabel(row.date))}</td><td>${escapeHtml(row.item)}</td><td>${escapeHtml(row.category)}</td><td class="amount">${rupiah(row.amount)}</td></tr>`,
    ).join('')
    : '';

  const emptyMessage = hasRows ? '' : '<p class="empty-state"><strong>Belum ada catatan minggu ini</strong><span>Mulai dari yang kecil, misalnya kopi 25rb.</span></p>';
  const totalLabel = rupiah(summary.total);
  const dateRange = `${escapeHtml(dateLabel(summary.from))} sampai ${escapeHtml(dateLabel(summary.to))}`;

  // Warm paper frames a personal note; the red bar singles out the largest category.
  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>Catatan dari Lyta | Laporan Mingguan</title>
<style>
:root{color-scheme:light;--paper:#F7F2E8;--ink:#1F1D1A;--muted:#5A544B;--border:#DED6C6;--accent:#B8332A}
*{box-sizing:border-box}
html{background:var(--paper);color:var(--ink);font-family:Georgia,'Times New Roman',serif}
body{margin:0;min-width:0;background:var(--paper);color:var(--ink)}
a{color:var(--ink)}
:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
.page{width:min(100% - 32px,760px);margin:0 auto;padding:34px 0 48px}
.masthead{border-bottom:1px solid var(--border);padding-bottom:19px;margin-bottom:22px}
.eyebrow{margin:0 0 8px;color:var(--muted);font:600 .78rem/1.4 Arial,sans-serif;letter-spacing:.04em}
h1{font-size:clamp(2rem,7vw,3.25rem);font-weight:500;letter-spacing:-.035em;line-height:1.04;margin:0}
.range{font: .95rem/1.5 Arial,sans-serif;color:var(--muted);margin:12px 0 0}
.total{font-size:1.12rem;font-weight:700;margin:16px 0 0}
.note{border:1px solid var(--border);padding:16px 18px;margin:0 0 28px;background:rgba(255,255,255,.22)}
.note-label{font:600 .75rem/1.4 Arial,sans-serif;color:var(--muted);margin:0 0 7px}
.note p:last-child{font-size:1.02rem;line-height:1.55;margin:0;overflow-wrap:anywhere}
section{margin:0 0 30px}
h2{font-size:1.38rem;line-height:1.2;font-weight:500;margin:0 0 16px}
.category-chart,.daily-chart{margin:0;padding:0;list-style:none}
.category-row{margin:0 0 13px}
.category-label{display:flex;justify-content:space-between;gap:12px;font: .9rem/1.4 Arial,sans-serif;margin-bottom:5px;overflow-wrap:anywhere}
.category-label strong{flex:0 0 auto;font-weight:600}
.track{height:12px;background:var(--border);border:1px solid var(--border);overflow:hidden}
.bar{display:block;height:100%;background:var(--muted)}
.bar.top{background:var(--accent)}
.daily-chart{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:8px;min-height:174px;align-items:end}
.day-column{display:flex;min-width:0;height:174px;flex-direction:column;align-items:center;justify-content:flex-end;gap:6px}
.day-amount,.day-label{font: .68rem/1.25 Arial,sans-serif;color:var(--muted);text-align:center;overflow-wrap:anywhere}
.day-track{height:100px;width:min(100%,42px);display:flex;align-items:flex-end;border-bottom:1px solid var(--border)}
.day-bar{display:block;width:100%;min-height:0;background:var(--muted)}
.day-label{color:var(--ink)}
.chart-empty{font: .92rem/1.5 Arial,sans-serif;color:var(--muted);margin:0}
.empty-state{border-top:1px solid var(--border);border-bottom:1px solid var(--border);padding:17px 0;margin:0 0 28px;display:grid;gap:6px}
.empty-state strong{font-size:1.15rem;font-weight:500}
.empty-state span{font: .9rem/1.5 Arial,sans-serif;color:var(--muted)}
.table-wrap{width:100%;max-width:100%}
table{border-collapse:collapse;width:100%;table-layout:fixed;font: .82rem/1.4 Arial,sans-serif}
th,td{padding:9px 6px;border-bottom:1px solid var(--border);text-align:left;overflow-wrap:anywhere;word-break:break-word;vertical-align:top}
th{font-weight:600;color:var(--muted)}
th:first-child,td:first-child{width:19%}
th:nth-child(2),td:nth-child(2){width:31%}
th:nth-child(3),td:nth-child(3){width:25%}
th:last-child,td:last-child{width:25%}
.amount{text-align:right;font-variant-numeric:tabular-nums}
footer{border-top:1px solid var(--border);padding-top:12px;color:var(--muted);font: .75rem/1.5 Arial,sans-serif}
@media(max-width:420px){.page{width:calc(100% - 24px);padding-top:24px}.note{padding:14px}.daily-chart{gap:4px}.day-amount,.day-label{font-size:.62rem}table{font-size:.72rem}th,td{padding:8px 3px}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important}}
</style>
</head>
<body>
<main class="page">
<header class="masthead">
<p class="eyebrow">Catatan dari Lyta</p>
<h1>Laporan minggu ini</h1>
<p class="range">${dateRange}</p>
<p class="total">Total ${totalLabel} <span>(${summary.count} catatan)</span></p>
</header>
<aside class="note" aria-label="Catatan Lyta"><p class="note-label">Catatan Lyta</p><p>${escapeHtml(note)}</p></aside>
${emptyMessage}
<section aria-labelledby="category-title"><h2 id="category-title">Ke mana uangmu minggu ini?</h2>${categoryChart}</section>
<section aria-labelledby="daily-title"><h2 id="daily-title">Pengeluaran per hari</h2>${dailyChart}</section>
<section aria-labelledby="transactions-title"><h2 id="transactions-title">Rincian catatan</h2>${hasRows ? `<div class="table-wrap"><table><thead><tr><th scope="col">Tanggal</th><th scope="col">Item</th><th scope="col">Kategori</th><th scope="col" class="amount">Nominal</th></tr></thead><tbody>${transactionRows}</tbody></table></div>` : '<p class="chart-empty">Belum ada transaksi untuk ditampilkan.</p>'}</section>
<footer>Disusun dari catatan tanggal ${dateRange}.</footer>
</main>
</body>
</html>`;
}
