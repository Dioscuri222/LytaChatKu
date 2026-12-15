import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAllowedUserId } from '../src/bot.ts';

test('parseAllowedUserId accepts positive integer IDs and rejects invalid values', () => {
  assert.equal(parseAllowedUserId('123456789'), 123456789);
  assert.equal(parseAllowedUserId(' 98765 '), 98765);
  for (const bad of [undefined, '', 'abc', '0', '-10', '12.5']) {
    assert.throws(() => parseAllowedUserId(bad));
  }
});
