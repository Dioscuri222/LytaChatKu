import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSystemInstruction, toBase64 } from '../src/ai.ts';
import { loadPersonaPrompt } from '../src/parse.ts';

test('buildSystemInstruction embeds Lyta persona, WIB clock, today items, recent items and history', () => {
  const persona = loadPersonaPrompt(readFileSync(new URL('../PERSONA.md', import.meta.url), 'utf8'));
  const prompt = buildSystemInstruction({
    personaPrompt: persona,
    today: '2026-12-15',
    nowTime: '18:33',
    weekSummary: 'Total: Rp50.000 (2 catatan)',
    todayItems: 'Total hari ini: Rp25.000\nkopi Rp25.000 (Minuman)',
    recentItems: '- 2026-12-06: Makan Siang Rp15.000 (Makanan)',
    memories: ['Fasya lagi di Jogja'],
    history: [{ role: 'user', text: 'Catat 1-6 Des' }, { role: 'assistant', text: 'Sudah aku catat.' }],
  });
  assert.match(prompt, /Sakurai Mika/);
  assert.match(prompt, /2026-12-15 18:33 WIB/);
  assert.match(prompt, /kopi Rp25\.000/);
  assert.match(prompt, /2026-12-06: Makan Siang/);
  assert.match(prompt, /Fasya lagi di Jogja/);
  assert.match(prompt, /User: Catat 1-6 Des/);
  assert.match(prompt, /"reportRange"/);
  assert.match(prompt, /"newMemories"/);
});

test('toBase64 encodes bytes identically in Node and Workers', () => {
  const bytes = new Uint8Array([72, 101, 108, 108, 111]);
  assert.equal(toBase64(bytes), 'SGVsbG8=');
});
