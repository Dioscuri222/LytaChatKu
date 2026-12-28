import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rupiah, summarize, weekText, todayText, toCsv, toKeepText, toHtml, defaultNote } from '../src/report.ts';
import type { Row } from '../src/db.ts';

const rows: Row[] = [
  { id: 1, item: 'nasi padang', amount: 30000, category: 'Makanan', date: '2026-12-09' },
  { id: 2, item: 'kopi', amount: 25000, category: 'Minuman', date: '2026-12-15' },
  { id: 3, item: 'bakso', amount: 20000, category: 'Makanan', date: '2026-12-15' },
  { id: 4, item: 'parkir', amount: 5000, category: 'Transportasi', date: '2026-12-15' },
];
const FROM = '2026-12-09';
const TO = '2026-12-15';

test('rupiah formats with Indonesian thousands separators', () => {
  assert.equal(rupiah(25000), 'Rp25.000');
  assert.equal(rupiah(1500000), 'Rp1.500.000');
});

test('summarize totals by category (largest first) and by every day in range', () => {
  const s = summarize(rows, FROM, TO);
  assert.equal(s.total, 80000);
  assert.equal(s.count, 4);
  assert.deepEqual(s.byCategory, [
    { category: 'Makanan', total: 50000 },
    { category: 'Minuman', total: 25000 },
    { category: 'Transportasi', total: 5000 },
  ]);
  assert.equal(s.byDay.length, 7);
  assert.deepEqual(s.byDay[0], { date: '2026-12-09', total: 30000 });
  assert.deepEqual(s.byDay[3], { date: '2026-12-12', total: 0 });
  assert.deepEqual(s.byDay[6], { date: '2026-12-15', total: 50000 });
});

test('weekText lists total and category shares', () => {
  const text = weekText(summarize(rows, FROM, TO));
  assert.match(text, /Total: Rp80\.000 \(4 catatan\)/);
  assert.match(text, /Makanan: Rp50\.000 \(63%\)/);
  assert.match(weekText(summarize([], FROM, TO)), /Belum ada catatan/);
});

test('todayText lists the day or says it is empty', () => {
  const text = todayText(rows.filter((r) => r.date === TO), TO);
  assert.match(text, /Rp50\.000/);
  assert.match(text, /kopi Rp25\.000 \(Minuman\)/);
  assert.match(todayText([], TO), /Belum ada catatan hari ini/);
});

test('toCsv adds a BOM for Excel, quotes fields and neutralises formulas', () => {
  const csv = toCsv([...rows.slice(0, 1), { id: 9, item: '=HYPERLINK("x"), "y"', amount: 1000, category: 'Lainnya', date: TO }]);
  assert.ok(csv.startsWith('\uFEFF'));
  const lines = csv.slice(1).trim().split('\r\n');
  assert.equal(lines[0], 'tanggal,item,kategori,nominal');
  assert.equal(lines[1], '2026-12-09,nasi padang,Makanan,30000');
  assert.equal(lines[2], `${TO},"'=HYPERLINK(""x""), ""y""",Lainnya,1000`);
});

test('toHtml escapes user text, marks the top category and has no em dash', () => {
  const evil: Row = { id: 5, item: '<script>alert(1)</script>', amount: 1000, category: 'Lainnya', date: TO };
  const html = toHtml(summarize([...rows, evil], FROM, TO), [...rows, evil], 'Catatan <b>Lyta</b>');
  assert.ok(!html.includes('<script>alert'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('Catatan &lt;b&gt;Lyta&lt;/b&gt;'));
  assert.match(html, /class="cat-name">Makanan<\/span>[\s\S]*?class="bar top"/);
  assert.ok(!html.includes('\u2014'));
  assert.ok(html.includes('<html lang="id">'));
});

test('toHtml empty state names the cause and the next action', () => {
  const html = toHtml(summarize([], FROM, TO), [], defaultNote(summarize([], FROM, TO)));
  assert.match(html, /Belum ada catatan minggu ini/);
  assert.match(html, /kopi 25rb/);
  assert.ok(!html.includes('class="bar'));
});

test('defaultNote talks about the top category, in Lyta voice', () => {
  assert.match(defaultNote(summarize(rows, FROM, TO)), /Makanan/);
  assert.match(defaultNote(summarize([], FROM, TO)), /lupa nyatet/);
});

test('toKeepText formats newest day first for Google Keep copy-paste', () => {
  const txt = toKeepText([
    { id: 1, item: 'Makan Siang', amount: 17000, category: 'Makanan', date: '2026-12-10' },
    { id: 2, item: 'Lemon Tea', amount: 5000, category: 'Minuman', date: '2026-12-10' },
    { id: 3, item: 'Susu', amount: 10000, category: 'Minuman', date: '2026-12-11' },
    { id: 4, item: 'Makan Malem', amount: 13000, category: 'Makanan', date: '2026-12-11' },
  ]);
  assert.equal(
    txt,
    [
      '11 Desember Jumat',
      '10.000 Susu',
      '13.000 Makan Malem',
      '= 23.000',
      '',
      '10 Desember Kamis',
      '17.000 Makan Siang',
      '5.000 Lemon Tea',
      '= 22.000',
    ].join('\n'),
  );
  assert.equal(toKeepText([]), 'Belum ada catatan.');
});

test('toKeepText calculates running balance when income rows are present', () => {
  const txt = toKeepText([
    { id: 1, item: 'Pemasukan', amount: 100000, category: 'Lainnya', date: '2026-12-06', kind: 'income' },
    { id: 2, item: 'Makan Siang', amount: 70000, category: 'Makanan', date: '2026-12-06', kind: 'expense' },
    { id: 3, item: 'Susu', amount: 40000, category: 'Minuman', date: '2026-12-07', kind: 'expense' },
  ]);
  assert.equal(
    txt,
    [
      '7 Desember Senin',
      '40.000 Susu',
      '= 40.000 - 30.000',
      '= -10.000',
      '',
      '6 Desember Minggu',
      '+100.000',
      '70.000 Makan Siang',
      '= 70.000 - 100.000',
      '= 30.000',
    ].join('\n'),
  );
});

test('toKeepText separates saving_in (reduces cash) and saving_out (does not reduce cash)', () => {
  const txt = toKeepText([
    { id: 1, item: 'Pemasukan', amount: 200000, category: 'Lainnya', date: '2026-12-24', kind: 'income' },
    { id: 2, item: 'Tabungan', amount: 60000, category: 'Lainnya', date: '2026-12-24', kind: 'saving_in' },
    { id: 3, item: 'meja', amount: 145000, category: 'Belanja', date: '2026-12-24', kind: 'saving_out' },
  ]);
  assert.equal(
    txt,
    [
      '24 Desember Kamis',
      '+200.000',
      '60.000 [Ke Tabungan] Tabungan',
      '[Dari Tabungan] 145.000 meja',
      '= 60.000 - 200.000',
      '= 140.000',
    ].join('\n'),
  );
  assert.equal(
    summarize(
      [
        { id: 2, item: 'Tabungan', amount: 60000, category: 'Lainnya', date: '2026-12-24', kind: 'saving_in' },
        { id: 3, item: 'meja', amount: 145000, category: 'Belanja', date: '2026-12-24', kind: 'saving_out' },
      ],
      '2026-12-21',
      '2026-12-27',
    ).total,
    0,
  );
});
