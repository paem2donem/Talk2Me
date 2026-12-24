import test from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY, canonical, mergeState, sumDays, syncOnce } from '../public/sync.js';
const st = (x) => ({ ...structuredClone(EMPTY), ...x });
const L = (id, at, x = {}) => ({ id, at, reads: {}, done: {}, doneAt: {}, ...x });

test('birleştirme sıradan bağımsız ve tekrarlanabilir', () => {
  const a = st({ days: { pc: { d1: 60 } }, words: [{ w: 'world', at: 5 }], deleted: { 'g-9': 1 },
    lessons: { 'g-1': L('g-1', 10, { title: 'A', done: { article: true }, doneAt: { article: 10 } }), 'g-9': L('g-9', 1) } });
  const b = st({ days: { pc: { d1: 40 }, tel: { d1: 30 } }, words: [{ w: 'World', at: 2 }, { w: 'thin', at: 9 }],
    lessons: { 'g-1': L('g-1', 20, { title: 'A', done: { article: false, vocabulary: true }, doneAt: { article: 5, vocabulary: 20 }, svg: 'x' }), 'g-9': L('g-9', 99) } });
  const m = mergeState(a, b);
  assert.equal(canonical(m), canonical(mergeState(b, a)));
  assert.equal(canonical(m), canonical(mergeState(m, a)));
  assert.equal(canonical(m), canonical(mergeState(m, m)));
  assert.deepEqual(sumDays(m.days), { d1: 90 });
  assert.deepEqual(m.words.map((x) => x.w), ['thin', 'world']);
  assert.deepEqual(m.lessons['g-1'].done, { article: true, vocabulary: true });
  assert.ok(!('g-9' in m.lessons), 'silinen ders geri gelmez');
});
test('geri alınan tik korunur', () => {
  const m = mergeState(st({ lessons: { x: L('x', 1, { done: { article: true }, doneAt: { article: 1 } }) } }),
    st({ lessons: { x: L('x', 2, { done: { article: false }, doneAt: { article: 2 } }) } }));
  assert.equal(m.lessons.x.done.article, false);
});

test('tercihlerde son kaydedilen geçerli', () => {
  const a = st({ prefs: { at: 5, me: 'C1' } }), b = st({ prefs: { at: 9, me: 'B1' } });
  assert.equal(mergeState(a, b).prefs.me, 'B1');
  assert.equal(mergeState(b, a).prefs.me, 'B1');
  assert.equal(mergeState(st({}), a).prefs.me, 'C1');
});

// Bulut yerine bellekteki tek kayıt. conflicts: ilk kaç yazmada araya öbür cihaz girsin.
function cloud(conflicts = 0) {
  let doc = null, n = 0;
  const c = { puts: 0, load: async () => structuredClone(doc), save: async (state, tag) => {
    if (conflicts-- > 0 || tag !== doc?.tag) return false;
    doc = { state: structuredClone(state), tag: `t${++n}` }; c.puts++;
    return true;
  } };
  return c;
}
const dev = (c, s) => { const d = { s, sync: () => syncOnce({ load: c.load, save: c.save, read: () => d.s, write: (x) => { d.s = x; } }) }; return d; };

test('iki cihaz aynı sonuca ulaşır, boş yere yazmaz', async () => {
  const c = cloud(1);
  const pc = dev(c, st({ mistakes: [{ wrong: 'I go', right: 'I went – düzeltme ğüş', why: 'x', at: 1 }], lessons: { 'r-a': L('r-a', 1, { done: { article: true }, doneAt: { article: 1 } }) } }));
  const tel = dev(c, st({ lessons: { 'g-2': L('g-2', 2, { title: 'T' }) } }));
  await pc.sync(); await tel.sync(); await pc.sync();
  assert.equal(canonical(pc.s), canonical(tel.s));
  assert.deepEqual(Object.keys(pc.s.lessons).sort(), ['g-2', 'r-a']);
  assert.equal(tel.s.mistakes[0].right, 'I went – düzeltme ğüş');
  const before = c.puts;
  await pc.sync(); await tel.sync();
  assert.equal(c.puts, before);
});
test('beklerken değişen kayıt ezilmez', async () => {
  const c = cloud(), pc = dev(c, st({ words: [{ w: 'a', at: 1 }] }));
  const save = c.save;
  c.save = async (...x) => { pc.s = st({ words: [{ w: 'b', at: 2 }, ...pc.s.words] }); return save(...x); };
  await pc.sync();
  assert.deepEqual(pc.s.words.map((x) => x.w), ['b', 'a']);
});
test('sürekli çakışma ve yeni sürümün kaydı hata verir, yerel kayıt durur', async () => {
  const pc = dev(cloud(9), st({ words: [{ w: 'a', at: 1 }] }));
  await assert.rejects(pc.sync(), /çakıştı/);
  const c = cloud();
  await c.save({ ...EMPTY, v: 2 });
  await assert.rejects(dev(c, st({})).sync(), /eski/);
  assert.equal(pc.s.words.length, 1);
});
