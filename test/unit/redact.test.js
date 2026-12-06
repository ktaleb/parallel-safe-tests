import test from 'node:test';
import assert from 'node:assert/strict';
import { redact, PstError } from '../../src/redact.js';

test('URL and key=value passwords are redacted', () => {
  assert.equal(redact('postgresql://u:s3cr%40t@h:5432/db'), 'postgresql://u:***@h:5432/db');
  assert.equal(redact('redis://:pw@h:6379'), 'redis://:***@h:6379');
  assert.equal(redact("host=h password='a b' user=u"), 'host=h password=*** user=u');
  assert.equal(redact('postgresql://u@h/db'), 'postgresql://u@h/db');
});

test('errors redact their message and hint', () => {
  const e = new PstError('bad postgresql://u:pw@h/db', { hint: 'try redis://:x@h' });
  assert.ok(!e.message.includes('pw') && !e.hint.includes(':x@'));
});
