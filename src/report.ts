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

function kindLabel(kind: Row['kind']): string {
  switch (kind) {
    case 'income': return 'Uang masuk';
    case 'saving_in': return 'Ke Tabungan';
    case 'saving_out': return 'Dari Tabungan';
    default: return 'Harian';
  }
}

function kindBucket(kind: Row['kind']): 'expense' | 'income' | 'saving' {
  if (kind === 'income') return 'income';
  if (kind === 'saving_in' || kind === 'saving_out') return 'saving';
  return 'expense';
}

function sparklineSvg(points: number[], tone: 'ink' | 'coral' | 'gain'): string {
  if (points.length < 2) return '';
  const max = Math.max(...points);
  const min = Math.min(...points);
  const range = Math.max(1, max - min);
  const coords = points
    .map((p, i) => {
      const x = (i / (points.length - 1)) * 62 + 1;
      const y = 18 - ((p - min) / range) * 14;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const stroke = tone === 'coral' ? 'var(--accent)' : tone === 'gain' ? 'var(--gain)' : 'var(--ink-3)';
  return `<svg width="64" height="20" viewBox="0 0 64 20" class="spark" aria-hidden="true"><polyline fill="none" stroke="${stroke}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" points="${coords}"/></svg>`;
}

export function toHtml(summary: Summary, rows: Row[], note: string): string {
  const SAVING_TARGET = 120_000;
  const inRangeRows = rows.filter((r) => r.date >= summary.from && r.date <= summary.to);
  const hasCashExpenses = summary.count > 0;
  const hasAnyRows = inRangeRows.length > 0;

  let weekIncome = 0;
  let weekSavingIn = 0;
  let weekSavingOut = 0;
  for (const r of inRangeRows) {
    if (r.kind === 'income') weekIncome += r.amount;
    else if (r.kind === 'saving_in') weekSavingIn += r.amount;
    else if (r.kind === 'saving_out') weekSavingOut += r.amount;
  }
  const cashRemaining = weekIncome - summary.total - weekSavingIn;
  const savingPct = Math.min(100, Math.round((weekSavingIn / SAVING_TARGET) * 100));
  const savingShort = Math.max(0, SAVING_TARGET - weekSavingIn);
  const activeDays = summary.byDay.filter((d) => d.total > 0).length;

  const dailyPoints = summary.byDay.map((d) => d.total);
  const cumulativeCash: number[] = [];
  let running = 0;
  for (const d of summary.byDay) {
    const dayIn = inRangeRows.filter((r) => r.date === d.date && r.kind === 'income').reduce((s, r) => s + r.amount, 0);
    const daySaveIn = inRangeRows.filter((r) => r.date === d.date && r.kind === 'saving_in').reduce((s, r) => s + r.amount, 0);
    running += dayIn - d.total - daySaveIn;
    cumulativeCash.push(running);
  }

  const categoryMax = Math.max(1, ...summary.byCategory.map((item) => item.total));
  const dayMax = Math.max(1, ...summary.byDay.map((item) => item.total));
  const topDayDate = summary.byDay.reduce((best, cur) => (cur.total > best.total ? cur : best), summary.byDay[0] ?? { date: '', total: 0 }).date;

  const categoryChart = hasCashExpenses
    ? `<ol class="cat-list" aria-label="Pengeluaran berdasarkan kategori">${summary.byCategory.map((item, index) => {
      const width = Math.max(3, (item.total / categoryMax) * 100);
      const share = Math.round((item.total / Math.max(1, summary.total)) * 100);
      const className = index === 0 ? 'bar top' : 'bar';
      return `<li class="cat-row"><div class="cat-head"><span class="cat-name">${escapeHtml(item.category)}</span><span class="cat-meta"><strong class="tnum">${rupiah(item.total)}</strong> <em>${share}%</em></span></div><div class="cat-track"><span class="${className}" style="width:${width.toFixed(2)}%" aria-hidden="true"></span></div></li>`;
    }).join('')}</ol>`
    : '<p class="muted-empty">Belum ada pengeluaran buat dihitung di sini.</p>';

  // Crisp SVG bar chart with dashed horizontal gridlines (editorial gallery style)
  const svgW = 640;
  const svgH = 210;
  const padL = 56;
  const padR = 12;
  const padT = 18;
  const padB = 30;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const slotW = plotW / Math.max(1, summary.byDay.length);
  const barW = Math.min(34, slotW * 0.46);
  const gridTicks = [0.5, 1].map((f) => Math.round((dayMax * f) / 1000) * 1000);
  const dailySvg = hasCashExpenses
    ? `<div class="chart-wrap">
<div class="chart-readout" id="chart-readout">Tap atau arahin kursor ke batangnya kalau penasaran nominalnya.</div>
<svg viewBox="0 0 ${svgW} ${svgH}" class="daily-svg" role="img" aria-label="Grafik pengeluaran harian">
${gridTicks.map((val) => {
      const y = padT + plotH - (val / Math.max(1, dayMax)) * plotH;
      const lbl = val >= 1000 ? `${Math.round(val / 1000)}rb` : String(val);
      return `<line x1="${padL}" x2="${svgW - padR}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" class="grid-line"/><text x="${padL - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="axis-lbl tnum">${lbl}</text>`;
    }).join('')}
<line x1="${padL}" x2="${svgW - padR}" y1="${padT + plotH}" y2="${padT + plotH}" class="base-line"/>
<text x="${padL - 10}" y="${padT + plotH + 4}" text-anchor="end" class="axis-lbl tnum">0</text>
${summary.byDay.map((d, i) => {
      const h = d.total === 0 ? 0 : Math.max(4, (d.total / Math.max(1, dayMax)) * plotH);
      const x = padL + i * slotW + (slotW - barW) / 2;
      const y = padT + plotH - h;
      const isTop = d.total > 0 && d.date === topDayDate;
      const label = escapeHtml(dateLabel(d.date));
      const amtLabel = rupiah(d.total);
      return `<g class="bar-slot" data-label="${label}" data-amount="${amtLabel}" tabindex="0">
<rect x="${(padL + i * slotW).toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH + 22}" fill="transparent"/>
<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" class="${isTop ? 'svg-bar top' : 'svg-bar'}"/>
<text x="${(x + barW / 2).toFixed(1)}" y="${svgH - 8}" text-anchor="middle" class="axis-lbl">${label}</text>
</g>`;
    }).join('')}
</svg></div>`
    : '<p class="muted-empty">Belum ada data harian untuk digambar.</p>';

  const orderedRows = [...inRangeRows].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  const transactionRows = orderedRows
    .map((row) => {
      const bucket = kindBucket(row.kind);
      const badgeClass =
        row.kind === 'income' ? 'badge gain' : row.kind === 'saving_in' ? 'badge warn' : row.kind === 'saving_out' ? 'badge accent' : 'badge';
      const prefix = row.kind === 'income' ? '+' : row.kind === 'saving_out' ? '' : '';
      const amtClass = row.kind === 'income' ? 'amount gain tnum' : 'amount tnum';
      return `<tr data-bucket="${bucket}"><td class="tnum muted">${escapeHtml(dateLabel(row.date))}</td><td><div class="item-cell">${escapeHtml(row.item)}</div><div class="sub-cat">${escapeHtml(row.category)}</div></td><td><span class="${badgeClass}">${escapeHtml(kindLabel(row.kind))}</span></td><td class="${amtClass}">${prefix}${rupiah(row.amount)}</td></tr>`;
    })
    .join('');

  const emptyMessage = !hasAnyRows
    ? '<p class="empty-state"><strong>Belum ada catatan minggu ini</strong><span>Mulai dari yang kecil aja, misalnya kopi 25rb.</span></p>'
    : '';
  const totalLabel = rupiah(summary.total);
  const dateRange = `${escapeHtml(dateLabel(summary.from))} sampai ${escapeHtml(dateLabel(summary.to))}`;
  const headline = hasAnyRows
    ? `Kamu udah keluarin <strong class="tnum">${totalLabel}</strong> dari <strong class="tnum">${rupiah(weekIncome)}</strong> yang masuk. Sisa di pegangan sekarang <strong class="tnum ${cashRemaining < 0 ? 'loss' : ''}">${rupiah(cashRemaining)}</strong>.`
    : 'Belum ada yang kamu catat, nih. Aku juga bingung mau ngitung apa.';
  const savingSub =
    savingShort === 0
      ? `Udah nyampe target ${rupiah(SAVING_TARGET)}!`
      : `${savingPct}% dari ${rupiah(SAVING_TARGET)} (kurang ${rupiah(savingShort)})`;

  // Editorial Coral & Gallery Paper inspired by remix-subscription-billing-dashboard.
  // Single self-contained HTML file (0 external requests, 0 AI tokens, dark mode aware).
  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Laporan Keuangan Lyta</title>
<style>
:root{
  --canvas:#FFFFFF;
  --surface:#F7F6F4;
  --sunken:#F1F0EC;
  --ink:#111111;
  --ink-2:#3F3F44;
  --ink-3:#6B6B72;
  --line:rgba(17,17,17,0.08);
  --line-strong:rgba(17,17,17,0.16);
  --accent:#F96B3D;
  --accent-text:#D84F22;
  --gain:#1A7F5A;
  --gain-bg:rgba(26,127,90,0.09);
  --warn:#B45309;
  --warn-bg:rgba(180,83,9,0.09);
  --accent-bg:rgba(249,107,61,0.10);
  --loss:#DF1B41;
  --pill-bg:rgba(17,17,17,0.05);
  --pill-active:#FFFFFF;
  --shadow-pill:0 1px 2px rgba(17,17,17,0.08),0 0 0 1px rgba(17,17,17,0.06);
  --font-sans:ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;
}
:root[data-theme="dark"]{
  --canvas:#111113;
  --surface:#18181B;
  --sunken:#222226;
  --ink:#F4F4F5;
  --ink-2:#D4D4D8;
  --ink-3:#A1A1AA;
  --line:rgba(255,255,255,0.09);
  --line-strong:rgba(255,255,255,0.18);
  --accent:#FB7C52;
  --accent-text:#FB8E6A;
  --gain:#4ADE80;
  --gain-bg:rgba(74,222,128,0.12);
  --warn:#FBBF24;
  --warn-bg:rgba(251,191,36,0.12);
  --accent-bg:rgba(251,124,82,0.14);
  --loss:#FB7185;
  --pill-bg:rgba(255,255,255,0.07);
  --pill-active:#27272A;
  --shadow-pill:0 1px 2px rgba(0,0,0,0.4),0 0 0 1px rgba(255,255,255,0.08);
}
@media(prefers-color-scheme:dark){
  :root:not([data-theme="light"]){
    --canvas:#111113;
    --surface:#18181B;
    --sunken:#222226;
    --ink:#F4F4F5;
    --ink-2:#D4D4D8;
    --ink-3:#A1A1AA;
    --line:rgba(255,255,255,0.09);
    --line-strong:rgba(255,255,255,0.18);
    --accent:#FB7C52;
    --accent-text:#FB8E6A;
    --gain:#4ADE80;
    --gain-bg:rgba(74,222,128,0.12);
    --warn:#FBBF24;
    --warn-bg:rgba(251,191,36,0.12);
    --accent-bg:rgba(251,124,82,0.14);
    --loss:#FB7185;
    --pill-bg:rgba(255,255,255,0.07);
    --pill-active:#27272A;
    --shadow-pill:0 1px 2px rgba(0,0,0,0.4),0 0 0 1px rgba(255,255,255,0.08);
  }
}
@keyframes growX{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@keyframes growY{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@keyframes fadeUp{from{opacity:0;transform:translate3d(0,12px,0)}to{opacity:1;transform:translate3d(0,0,0)}}
*{box-sizing:border-box}
html{background:var(--canvas);color:var(--ink);font-family:var(--font-sans);font-size:14px;line-height:1.45;-webkit-font-smoothing:antialiased;transition:background-color .2s ease,color .2s ease}
body{margin:0;background:var(--canvas);color:var(--ink);overflow-x:clip;transition:background-color .2s ease,color .2s ease}
.tnum{font-variant-numeric:tabular-nums;font-feature-settings:'tnum'}
.page{width:min(100% - 32px,1080px);margin:0 auto;padding:28px 0 84px}
.header{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px;padding-bottom:16px;border-bottom:1px solid var(--line)}
.header-right{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.theme-btn{appearance:none;display:inline-flex;align-items:center;gap:6px;min-height:34px;padding:0 12px;border-radius:999px;border:1px solid var(--line-strong);background:var(--surface);color:var(--ink-2);font:500 12px/1 var(--font-sans);cursor:pointer;transition:background-color .15s ease,color .15s ease,border-color .15s ease}
.theme-btn:hover{color:var(--ink);background:var(--sunken)}
.theme-btn:focus-visible,.tab:focus-visible,.bar-slot:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.eyebrow{margin:0 0 4px;font-size:12px;font-weight:500;color:var(--accent-text);letter-spacing:.01em}
h1{margin:0;font-size:24px;line-height:30px;font-weight:600;letter-spacing:-0.02em}
.period{font-size:12px;color:var(--ink-3)}
.grid{display:grid;grid-template-columns:minmax(0,1fr) 270px;gap:40px;margin-top:28px;align-items:start}
.grid > *{min-width:0}
.lead{margin:0;font-size:19px;line-height:27px;letter-spacing:-0.015em;color:var(--ink-2);max-width:62ch;overflow-wrap:anywhere}
.lead strong{color:var(--ink);font-weight:600}
.lead .loss{color:var(--loss)}
.kpis{margin:24px 0 0;padding:0;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.kpi{padding:16px 16px 16px 0;display:flex;flex-direction:column;gap:4px;min-width:0;animation:fadeUp .38s cubic-bezier(.22,1,.36,1) both}
.kpi:nth-child(2){animation-delay:35ms}
.kpi:nth-child(3){animation-delay:70ms}
.kpi:nth-child(4){animation-delay:105ms}
.kpi:nth-child(5){animation-delay:140ms}
.kpi:nth-child(6){animation-delay:175ms}
.kpi:nth-child(3n+2),.kpi:nth-child(3n+3){padding-left:16px;border-left:1px solid var(--line)}
.kpi:nth-child(n+4){border-top:1px solid var(--line)}
.kpi-label{font-size:12px;color:var(--ink-3);font-weight:500}
.kpi-row{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.kpi-val{font-size:20px;line-height:26px;font-weight:600;letter-spacing:-0.02em;color:var(--ink)}
.kpi-val.loss{color:var(--loss)}
.kpi-val.gain{color:var(--gain)}
.kpi-sub{font-size:11.5px;color:var(--ink-3)}
.spark{flex:0 0 auto}
.save-bar-track{display:block;width:100%;height:5px;background:var(--sunken);border-radius:999px;overflow:hidden;margin-top:6px}
.save-bar-fill{display:block;height:100%;background:var(--accent);border-radius:999px;transform-origin:left;animation:growX .5s cubic-bezier(.2,.8,.2,1) both}
section{margin-top:32px}
.sec-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}
h2{margin:0;font-size:14px;font-weight:600;color:var(--ink);letter-spacing:-0.01em}
.chart-readout{font-size:12px;color:var(--ink-3);min-height:18px;margin-bottom:6px}
.daily-svg{width:100%;height:auto;display:block;overflow:hidden}
.grid-line{stroke:var(--line);stroke-dasharray:2 4}
.base-line{stroke:var(--line-strong)}
.axis-lbl{fill:var(--ink-3);font-size:11px;font-family:var(--font-sans)}
.svg-bar{fill:var(--ink-3);opacity:.42;transform-box:fill-box;transform-origin:bottom;animation:growY .45s cubic-bezier(.2,.8,.2,1) both;transition:opacity .15s ease,fill .15s ease}
.svg-bar.top{fill:var(--accent);opacity:1}
.bar-slot{cursor:pointer;outline:none}
.bar-slot:hover .svg-bar,.bar-slot:focus-visible .svg-bar,.bar-slot.is-active .svg-bar{opacity:1;fill:var(--accent)}
.daily-svg.has-active .bar-slot:not(.is-active) .svg-bar{opacity:.26}
.tablist{position:relative;display:inline-flex;flex-wrap:nowrap;gap:2px;padding:2px;border-radius:8px;background:var(--pill-bg);max-width:100%}
.tab-indicator{position:absolute;top:2px;left:0;height:calc(100% - 4px);border-radius:6px;background:var(--pill-active);box-shadow:var(--shadow-pill);pointer-events:none;z-index:0;opacity:0;transition:transform .26s cubic-bezier(.22,1,.36,1),width .26s cubic-bezier(.22,1,.36,1),opacity .15s ease}
.tablist.has-ind .tab-indicator{opacity:1}
.tab{position:relative;z-index:1;appearance:none;border:0;background:transparent;color:var(--ink-3);font:500 12px/1 var(--font-sans);min-height:32px;padding:0 10px;border-radius:6px;cursor:pointer;transition:color .15s ease,background-color .15s ease}
.tab:hover{color:var(--ink)}
.tab[aria-pressed="true"]{background:var(--pill-active);color:var(--ink);box-shadow:var(--shadow-pill)}
.tablist.has-ind .tab[aria-pressed="true"]{background:transparent;box-shadow:none}
.table-wrap{width:100%;max-width:100%;overflow-x:clip;overflow-y:visible}
table{border-collapse:separate;border-spacing:0;width:100%;table-layout:fixed;font-size:13px}
th{padding:8px 6px 8px 0;text-align:left;font-size:11.5px;font-weight:500;color:var(--ink-3);border-bottom:1px solid var(--line)}
th.col-date{width:20%}
th.col-item{width:34%}
th.col-kind{width:23%}
th.amount,td.amount{width:23%;text-align:right;padding-right:0}
td{padding:11px 6px 11px 0;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}
tbody tr:hover{background:var(--surface)}
tbody tr[hidden]{display:none}
.muted{color:var(--ink-3);white-space:nowrap}
.item-cell{color:var(--ink);font-weight:500;overflow-wrap:anywhere}
.sub-cat{font-size:11.5px;color:var(--ink-3)}
.badge{display:inline-block;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:500;background:var(--sunken);color:var(--ink-2);white-space:nowrap}
.badge.gain{background:var(--gain-bg);color:var(--gain)}
.badge.warn{background:var(--warn-bg);color:var(--warn)}
.badge.accent{background:var(--accent-bg);color:var(--accent-text)}
.amount{font-weight:500;white-space:nowrap}
.amount.gain{color:var(--gain)}
.rail{display:flex;flex-direction:column;gap:24px}
.note-card{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:16px;animation:fadeUp .42s cubic-bezier(.22,1,.36,1) 120ms both}
.note-label{margin:0 0 6px;font-size:11.5px;font-weight:600;color:var(--accent-text)}
.note-card p:last-child{margin:0;font-size:13px;line-height:1.55;color:var(--ink-2);overflow-wrap:anywhere}
.cat-list{margin:12px 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:12px}
.cat-head{display:flex;justify-content:space-between;gap:8px;font-size:12.5px;margin-bottom:5px}
.cat-name{color:var(--ink-2);overflow-wrap:anywhere}
.cat-meta{color:var(--ink-3);white-space:nowrap}
.cat-meta strong{color:var(--ink);font-weight:600}
.cat-meta em{font-style:normal;margin-left:4px;font-size:11.5px}
.cat-track{height:6px;background:var(--sunken);border-radius:999px;overflow:hidden}
.bar{display:block;height:100%;background:var(--ink-3);opacity:.5;border-radius:999px;transform-origin:left;animation:growX .5s cubic-bezier(.2,.8,.2,1) .2s both}
.bar.top{background:var(--accent);opacity:1}
.muted-empty{font-size:12.5px;color:var(--ink-3);margin:8px 0 0}
.empty-state{margin:24px 0 0;padding:18px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line);display:grid;gap:4px}
.empty-state strong{font-size:15px;font-weight:600}
.empty-state span{font-size:13px;color:var(--ink-3)}
footer{margin-top:40px;padding-top:14px;border-top:1px solid var(--line);font-size:12px;color:var(--ink-3);display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px}
@media(max-width:900px){
  .grid{grid-template-columns:minmax(0,1fr);gap:28px}
  .rail{padding-top:20px;border-top:1px solid var(--line)}
}
@media(max-width:600px){
  .page{width:calc(100% - 24px);padding-top:20px}
  .lead{font-size:16.5px;line-height:24px}
  .kpis{grid-template-columns:repeat(2,minmax(0,1fr))}
  .kpi,.kpi:nth-child(3n+2),.kpi:nth-child(3n+3){padding:12px 10px 12px 0;border-left:0}
  .kpi:nth-child(even){padding-left:12px;border-left:1px solid var(--line)}
  .kpi:nth-child(n+3){border-top:1px solid var(--line)}
  .kpi-val{font-size:17px}
  .spark{display:none}
  table{font-size:12px}
  th.col-date{width:19%}
  th.col-item{width:34%}
  th.col-kind{width:23%}
  th.amount,td.amount{width:24%}
  .badge{font-size:10px;padding:2px 5px}
  .tab{padding:0 9px;min-height:36px}
  .theme-btn{min-height:36px}
}
@media(prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
</style>
</head>
<body>
<main class="page">
  <header class="header">
    <div>
      <p class="eyebrow">Dari meja Lyta</p>
      <h1>Ringkasan buat kamu</h1>
    </div>
    <div class="header-right">
      <span class="period tnum">${dateRange}</span>
      <button type="button" class="theme-btn" id="theme-toggle" aria-label="Ganti tema terang atau gelap">Tema</button>
    </div>
  </header>

  <div class="grid">
    <div>
      <p class="lead">${headline}</p>

      <dl class="kpis">
        <div class="kpi">
          <dt class="kpi-label">Pengeluaran</dt>
          <dd class="kpi-row" style="margin:0"><span class="kpi-val tnum">${totalLabel}</span>${sparklineSvg(dailyPoints, 'coral')}</dd>
          <dd class="kpi-sub" style="margin:0">${summary.count} kali keluar</dd>
        </div>
        <div class="kpi">
          <dt class="kpi-label">Uang masuk</dt>
          <dd class="kpi-row" style="margin:0"><span class="kpi-val gain tnum">${rupiah(weekIncome)}</span></dd>
          <dd class="kpi-sub" style="margin:0">Yang beneran masuk</dd>
        </div>
        <div class="kpi">
          <dt class="kpi-label">Sisa uang</dt>
          <dd class="kpi-row" style="margin:0"><span class="kpi-val tnum ${cashRemaining < 0 ? 'loss' : ''}">${rupiah(cashRemaining)}</span>${sparklineSvg(cumulativeCash, 'ink')}</dd>
          <dd class="kpi-sub" style="margin:0">${cashRemaining < 0 ? 'Eh, ini minus loh' : 'Setelah disisihin nabung'}</dd>
        </div>
        <div class="kpi">
          <dt class="kpi-label">Nabung</dt>
          <dd class="kpi-row" style="margin:0"><span class="kpi-val tnum">${rupiah(weekSavingIn)}</span></dd>
          <dd class="kpi-sub" style="margin:0">${savingSub}</dd>
          <dd class="save-bar-track" style="margin:6px 0 0" aria-hidden="true"><span class="save-bar-fill" style="width:${savingPct}%"></span></dd>
        </div>
        <div class="kpi">
          <dt class="kpi-label">Ambil tabungan</dt>
          <dd class="kpi-row" style="margin:0"><span class="kpi-val tnum">${rupiah(weekSavingOut)}</span></dd>
          <dd class="kpi-sub" style="margin:0">Nggak ganggu uang harian</dd>
        </div>
        <div class="kpi">
          <dt class="kpi-label">Hari aktif</dt>
          <dd class="kpi-row" style="margin:0"><span class="kpi-val tnum">${activeDays} / ${summary.byDay.length}</span></dd>
          <dd class="kpi-sub" style="margin:0">Hari kamu belanja</dd>
        </div>
      </dl>

      ${emptyMessage}

      <section aria-labelledby="daily-title">
        <div class="sec-head">
          <h2 id="daily-title">Jajan per hari</h2>
        </div>
        ${dailySvg}
      </section>

      <section aria-labelledby="tx-title">
        <div class="sec-head">
          <h2 id="tx-title">Yang kamu catat</h2>
          <div class="tablist" id="tx-tablist" role="group" aria-label="Filter catatan">
            <span class="tab-indicator" id="tab-indicator" aria-hidden="true"></span>
            <button type="button" class="tab" data-filter="all" aria-pressed="true">Semua</button>
            <button type="button" class="tab" data-filter="expense" aria-pressed="false">Harian</button>
            <button type="button" class="tab" data-filter="income" aria-pressed="false">Masuk</button>
            <button type="button" class="tab" data-filter="saving" aria-pressed="false">Tabungan</button>
          </div>
        </div>
        ${hasAnyRows ? `<div class="table-wrap"><table><thead><tr><th scope="col" class="col-date">Tanggal</th><th scope="col" class="col-item">Item</th><th scope="col" class="col-kind">Dari</th><th scope="col" class="amount">Nominal</th></tr></thead><tbody id="tx-body">${transactionRows}</tbody></table></div>` : '<p class="muted-empty">Kosong, nih.</p>'}
      </section>
    </div>

    <aside class="rail">
      <div class="note-card" aria-label="Catatan Lyta">
        <p class="note-label">Kata Lyta</p>
        <p>${escapeHtml(note)}</p>
      </div>
      <div aria-labelledby="cat-title">
        <h2 id="cat-title">Paling banyak ke mana?</h2>
        ${categoryChart}
      </div>
    </aside>
  </div>

  <footer>
    <span>Rekap ${dateRange}. Jangan lupa nyatet, ya.</span>
    <span>Lyta</span>
  </footer>
</main>
<script>
(function(){
  var root = document.documentElement;
  var themeBtn = document.getElementById('theme-toggle');
  var mq = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function currentTheme(){
    var saved = null;
    try { saved = localStorage.getItem('lyta_report_theme'); } catch (e) {}
    return saved === 'light' || saved === 'dark' ? saved : (mq && mq.matches ? 'dark' : 'light');
  }
  function applyTheme(t){
    root.setAttribute('data-theme', t);
    if (themeBtn) themeBtn.textContent = t === 'dark' ? 'Terang' : 'Gelap';
  }
  applyTheme(currentTheme());
  if (themeBtn) {
    themeBtn.addEventListener('click', function(){
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('lyta_report_theme', next); } catch (e) {}
      applyTheme(next);
    });
  }
  var readout = document.getElementById('chart-readout');
  var dailySvg = document.querySelector('.daily-svg');
  var slots = document.querySelectorAll('.bar-slot');
  var lastReadout = '';
  for (var i = 0; i < slots.length; i++) {
    (function(el){
      var show = function(){
        for (var s = 0; s < slots.length; s++) slots[s].classList.toggle('is-active', slots[s] === el);
        if (dailySvg) dailySvg.classList.add('has-active');
        var nextText = el.getAttribute('data-label') + ': ' + el.getAttribute('data-amount');
        if (readout && nextText !== lastReadout) {
          lastReadout = nextText;
          readout.textContent = nextText;
          if (!reduceMotion && readout.animate) {
            readout.animate(
              [
                { opacity: 0, transform: 'translate3d(0, 4px, 0)' },
                { opacity: 1, transform: 'translate3d(0, 0, 0)' }
              ],
              { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
            );
          }
        }
      };
      el.addEventListener('mouseenter', show);
      el.addEventListener('focus', show);
      el.addEventListener('click', show);
    })(slots[i]);
  }
  if (dailySvg) {
    dailySvg.addEventListener('mouseleave', function(){
      for (var s = 0; s < slots.length; s++) slots[s].classList.remove('is-active');
      dailySvg.classList.remove('has-active');
    });
  }
  var tablist = document.getElementById('tx-tablist');
  var tabInd = document.getElementById('tab-indicator');
  var tabs = document.querySelectorAll('.tab');
  var rows = Array.prototype.slice.call(document.querySelectorAll('#tx-body tr'));
  function moveIndicator(btn, instant) {
    if (!tablist || !tabInd || !btn) return;
    if (instant) tabInd.style.transition = 'none';
    tabInd.style.width = btn.offsetWidth + 'px';
    tabInd.style.transform = 'translate3d(' + btn.offsetLeft + 'px, 0, 0)';
    tablist.classList.add('has-ind');
    if (instant) {
      void tabInd.offsetWidth;
      tabInd.style.transition = '';
    }
  }
  var initialActive = document.querySelector('.tab[aria-pressed="true"]');
  if (initialActive) moveIndicator(initialActive, true);
  window.addEventListener('resize', function(){
    var cur = document.querySelector('.tab[aria-pressed="true"]');
    if (cur) moveIndicator(cur, true);
  });
  function playCascade(targets, fromY) {
    if (reduceMotion) return;
    for (var n = 0; n < targets.length; n++) {
      var el = targets[n];
      if (!el.animate) continue;
      el.animate(
        [
          { opacity: 0, transform: 'translate3d(0, ' + fromY + 'px, 0)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' }
        ],
        { duration: 340, delay: Math.min(n * 26, 240), easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
      );
    }
  }
  for (var j = 0; j < tabs.length; j++) {
    tabs[j].addEventListener('click', function(){
      var f = this.getAttribute('data-filter');
      for (var k = 0; k < tabs.length; k++) tabs[k].setAttribute('aria-pressed', tabs[k] === this ? 'true' : 'false');
      moveIndicator(this, false);
      var vis = [];
      for (var r = 0; r < rows.length; r++) {
        var hide = (f !== 'all' && rows[r].getAttribute('data-bucket') !== f);
        rows[r].hidden = hide;
        if (!hide) {
          rows[r].dataset.pos = 'in';
          vis.push(rows[r]);
        }
      }
      playCascade(vis, 18);
    });
  }
  if (!reduceMotion && rows.length > 0) {
    var initPos = function() {
      var vh = window.innerHeight || 800;
      for (var m = 0; m < rows.length; m++) {
        if (rows[m].hidden) continue;
        var rect = rows[m].getBoundingClientRect();
        rows[m].dataset.pos = rect.bottom < 0 ? 'above' : (rect.top > vh ? 'below' : 'in');
      }
    };
    initPos();
    function onScrollCheck() {
      var vh = window.innerHeight || 800;
      var fromBelow = [];
      var fromAbove = [];
      for (var m = 0; m < rows.length; m++) {
        var el = rows[m];
        if (el.hidden) continue;
        var rect = el.getBoundingClientRect();
        var prev = el.dataset.pos || 'in';
        if (rect.bottom < 0) {
          el.dataset.pos = 'above';
        } else if (rect.top > vh) {
          el.dataset.pos = 'below';
        } else {
          if (prev === 'below') fromBelow.push(el);
          else if (prev === 'above') fromAbove.push(el);
          el.dataset.pos = 'in';
        }
      }
      if (fromBelow.length > 0) playCascade(fromBelow, 26);
      if (fromAbove.length > 0) playCascade(fromAbove.reverse(), -26);
    }
    window.addEventListener('scroll', onScrollCheck, { passive: true });
  }
})();
</script>
</body>
</html>`;
}
