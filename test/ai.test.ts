import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSystemInstruction } from '../src/ai.ts';
import { loadPersonaPrompt } from '../src/parse.ts';

test('buildSystemInstruction embeds Lyta persona, date, summary and JSON contract', () => {
  const persona = loadPersonaPrompt(readFileSync(new URL('../PERSONA.md', import.meta.url), 'utf8'));
  const prompt = buildSystemInstruction(persona, '2026-12-15', 'Total: Rp50.000 (2 catatan)');
  assert.match(prompt, /Sakurai Mika/);
  assert.match(prompt, /You Holy Big Fat Ass/);
  assert.match(prompt, /2026-12-15/);
  assert.match(prompt, /Rp50\.000/);
  assert.match(prompt, /"intent": "expense" \| "report" \| "chat"/);
});
