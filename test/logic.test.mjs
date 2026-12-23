import test from 'node:test';
import assert from 'node:assert/strict';
import { extractString, sseParser, splitSentences, encodeWav, streak, systemPrompt, MODES } from '../public/logic.js';
test('extractString', () => {
  assert.equal(extractString('{"transcript":"a","reply":"He said \\"hi\\"', 'reply'), null);
  assert.equal(extractString('{"transcript":"x \\"reply\\": \\"no\\"","reply":"yes"', 'reply'), 'yes');
});
test('sse parçalı gelir', () => {
  const p = sseParser(), ev = (t) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] })}\r\n\r\n`;
  const s = ev('ab') + ev('cd'); let out = '';
  for (const c of s) out += p(c);
  assert.equal(out, 'abcd');
});
test('splitSentences metni kaybetmez', () => {
  assert.deepEqual(splitSentences('Hi there! Version 3.5 is out... Really? Yes'), ['Hi there!', 'Version 3.5 is out...', 'Really?', 'Yes']);
  assert.deepEqual(splitSentences('Node.js rocks.'), ['Node.js rocks.']);
  assert.deepEqual(splitSentences(''), []);
});
test('wav', () => { const w = encodeWav(new Float32Array(10), 16000); assert.equal(w.length, 64); assert.equal(String.fromCharCode(...w.slice(0, 4)), 'RIFF'); });
test('streak', () => {
  const t = new Date(2026, 11, 23);
  assert.equal(streak(['2026-12-22', '2026-12-21'], t), 2);
  assert.equal(streak(['2026-12-23', '2026-12-21'], t), 1);
  assert.equal(streak([], t), 0);
});
test('promptlar', () => { for (const mode in MODES) assert.match(systemPrompt({ mode, topic: 'X', explain: 'tr' }), /Turkish/); });
