import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildStaticSystemInstruction, buildDynamicUserInput, toBase64 } from '../src/ai.ts';
import { loadPersonaPrompt } from '../src/parse.ts';

test('buildStaticSystemInstruction stays 100% static for Gemini implicit caching', () => {
  const persona = loadPersonaPrompt(readFileSync(new URL('../PERSONA.md', import.meta.url), 'utf8'));
  const sys = buildStaticSystemInstruction(persona);
  assert.match(sys, /Sakurai Mika/);
  assert.match(sys, /"newMemories"/);
  assert.match(sys, /DILARANG menolak membantu/);
  assert.match(sys, /DILARANG mencatat saran atau pertanyaan/);
  assert.match(sys, /DILARANG menyalin angka dari "Obrolan terakhir"/);
  assert.ok(!sys.includes('2026-12-15'));
  assert.ok(!sys.includes('WIB'));
});

test('buildDynamicUserInput embeds WIB clock, memories, today items, recent items and history', () => {
  const input = buildDynamicUserInput({
    userText: 'jam berapa?',
    today: '2026-12-15',
    nowTime: '18:33',
    weekSummary: 'Total: Rp50.000 (2 catatan)',
    todayItems: 'Total hari ini: Rp25.000\nkopi Rp25.000 (Minuman)',
    financeSummary: '- Pemasukan mingguan acuan: Rp500.000\n- Target tabungan per minggu: Rp120.000',
    recentItems: '- 2026-12-06: Makan Siang Rp15.000 (Makanan)',
    memories: ['Fasya lagi di Jogja'],
    history: [{ role: 'user', text: 'Catat 1-6 Des' }, { role: 'assistant', text: 'Sudah aku catat.' }],
  });
  assert.match(input, /2026-12-15 18:33 WIB/);
  assert.match(input, /Rp500\.000/);
  assert.match(input, /Rp120\.000/);
  assert.match(input, /kopi Rp25\.000/);
  assert.match(input, /2026-12-06: Makan Siang/);
  assert.match(input, /Fasya lagi di Jogja/);
  assert.match(input, /User: Catat 1-6 Des/);
  assert.match(input, /Pesan user:\njam berapa\?/);
  assert.ok(
    input.indexOf('Obrolan terakhir') < input.indexOf('Keuangan minggu ini (ANGKA RESMI D1'),
    'Official D1 summary must appear after chat history to prevent recency-bias hallucinations',
  );
});

test('toBase64 encodes bytes identically in Node and Workers', () => {
  const bytes = new Uint8Array([72, 101, 108, 108, 111]);
  assert.equal(toBase64(bytes), 'SGVsbG8=');
});
