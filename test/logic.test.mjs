import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { partialString, readyLength, sseParser, splitSentences, encodeWav, streak, systemPrompt, MODES, SECTIONS, markWords, splitParagraphs, STEPS, isComplete, upsertLesson, CATEGORIES, LEVELS, lessonPrompt } from '../public/logic.js';
test('partialString', () => {
  assert.deepEqual(partialString('{"reply":"He said \\"hi\\"', 'reply'), { text: 'He said "hi"', done: false });
  assert.deepEqual(partialString('{"reply":"a\\', 'reply'), { text: 'a', done: false });
  assert.deepEqual(partialString('{"reply":"a\\u00', 'reply'), { text: 'a', done: false });
  assert.deepEqual(partialString('{"reply":"x \\"transcript\\": \\"no\\"","transcript":"yes"', 'transcript'), { text: 'yes', done: true });
  assert.deepEqual(partialString('{"rep', 'reply'), { text: '', done: false });
});
test('readyLength yalnızca biten cümleleri verir', () => {
  const r = (text, done = false) => text.slice(0, readyLength({ text, done }));
  assert.equal(r('Oh nice! Version 3.'), 'Oh nice! ');
  assert.equal(r('Hello'), '');
  assert.equal(r('Hello', true), 'Hello');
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
test('promptlar', () => { for (const mode in MODES) if (mode !== 'reading') assert.match(systemPrompt({ mode, topic: 'X', explain: 'tr' }), /Turkish/); });
test('okuma dersi promptları soruları içerir', () => {
  const lesson = { title: 'T', article: ['Para.'], questions: ['Q1?'], discussion: ['Q2?'], further: ['Q3?'] };
  for (const section in SECTIONS) {
    const p = systemPrompt({ mode: 'reading', lesson, section, explain: 'tr' });
    assert.ok(p.includes(lesson[section][0]) && p.includes('Para.') && !p.includes('undefined'));
  }
});
test('markWords', () => {
  const m = markWords("The world’s well-known thing, the end.", ['the', "World's", 'well-known']);
  assert.deepEqual(m.filter((x) => x.bad).map((x) => x.t), ['The', 'world’s', 'well-known', 'the']);
  assert.equal(m.map((x) => x.t).join(''), 'The world’s well-known thing, the end.');
});
test('splitParagraphs', () => {
  assert.deepEqual(splitParagraphs('A one.\n\nB  two.\r\n'), ['A one.', 'B two.']);
  const long = Array.from({ length: 60 }, (_, i) => `Sentence number ${i}.`).join(' ');
  const out = splitParagraphs(long);
  assert.ok(out.length > 1 && out.every((p) => p.length <= 701));
  assert.equal(out.join(' '), long);
});
test('hazır dersler eksiksiz', () => {
  const pub = new URL('../public/', import.meta.url);
  const list = JSON.parse(readFileSync(new URL('lessons.json', pub), 'utf8'));
  assert.equal(new Set(list.map((l) => l.id)).size, list.length);
  const sw = readFileSync(new URL('sw.js', pub), 'utf8');
  for (const l of list) {
    assert.ok(existsSync(new URL(`img/${l.id}.svg`, pub)) && sw.includes(`'${l.id}'`), l.id);
    assert.ok(l.id.startsWith('r-') && l.title && l.topic && l.article.length >= 4, l.id);
    assert.ok(l.vocabulary.length === 6 && l.vocabulary.every((v) => v.length === 6 && v.every(Boolean)), l.id);
    assert.ok(CATEGORIES.includes(l.topic) && LEVELS[l.level], l.id);
    assert.ok(l.questions.length === 3 && l.discussion.length === 4 && l.further.length === 4, l.id);
  }
});
test('her seviyenin promptu farklı', () => {
  assert.deepEqual(Object.keys(LEVELS).map(Number), [4, 5, 6, 7, 8, 9, 10]);
  assert.equal(new Set(Object.keys(LEVELS).map((n) => lessonPrompt(false, n))).size, 7);
});
test('upsertLesson ve tamamlanma', () => {
  const own = (id) => ({ id, own: true });
  assert.deepEqual(upsertLesson([own('g-1'), { id: 'r-a' }], own('g-2')).map((l) => l.id), ['g-2', 'r-a']);
  const many = Array.from({ length: 60 }, (_, i) => ({ id: `g-${i}` }));
  const out = upsertLesson([...many, { id: 'r-a' }], { id: 'g-new' });
  assert.ok(out.length === 61 && out.some((l) => l.id === 'r-a') && !out.some((l) => l.id === 'g-59'));
  assert.ok(isComplete({ done: Object.fromEntries(Object.keys(STEPS).map((k) => [k, true])) }) && !isComplete({ done: { article: true } }));
});
