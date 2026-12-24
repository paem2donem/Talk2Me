import test from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY, canonical, mergeState, sumDays, syncFile, syncOnce } from '../public/sync.js';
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

function github({ isPrivate = true, conflicts = 0 } = {}) {
  const files = {}; let n = 0, puts = 0;
  globalThis.fetch = async (url, o) => {
    const json = (status, x) => new Response(JSON.stringify(x), { status });
    if (o.headers.Authorization !== 'Bearer ok') return json(401, {});
    if (!url.includes('/contents/')) return json(200, { private: isPrivate });
    const name = url.split('/contents/')[1], file = files[name];
    if (o.method === 'PUT') {
      const b = JSON.parse(o.body);
      if (conflicts-- > 0 || b.sha !== (file ? file.sha : undefined)) return json(409, {});
      files[name] = { sha: `s${++n}`, content: b.content }; puts++;
      return json(200, {});
    }
    return file ? json(200, file) : json(404, {});
  };
  return { puts: () => puts, files };
}
const dev = (s, repo = 'u/d', token = 'ok', name = 'Deniz') => { const d = { s, sync: () => syncOnce({ repo, token, file: syncFile(name), read: () => d.s, write: (x) => { d.s = x; } }) }; return d; };

test('iki cihaz aynı sonuca ulaşır, boş yere yazmaz', async () => {
  const g = github({ conflicts: 1 });
  const pc = dev(st({ mistakes: [{ wrong: 'I go', right: 'I went – düzeltme ğüş', why: 'x', at: 1 }], lessons: { 'r-a': L('r-a', 1, { done: { article: true }, doneAt: { article: 1 } }) } }));
  const tel = dev(st({ lessons: { 'g-2': L('g-2', 2, { title: 'T' }) } }));
  await pc.sync(); await tel.sync(); await pc.sync();
  assert.equal(canonical(pc.s), canonical(tel.s));
  assert.deepEqual(Object.keys(pc.s.lessons).sort(), ['g-2', 'r-a']);
  assert.equal(tel.s.mistakes[0].right, 'I went – düzeltme ğüş');
  const before = g.puts();
  await pc.sync(); await tel.sync();
  assert.equal(g.puts(), before);
});
test('aynı depoyu kullanan iki kişinin kayıtları karışmaz', async () => {
  const g = github(), one = (id) => st({ lessons: { [id]: L(id, 1, { done: { article: true }, doneAt: { article: 1 } }) } });
  const a = dev(one('r-a'), 'u/d', 'ok', 'Işıl Çağ'), b = dev(one('r-b'), 'u/d', 'ok', 'Deniz');
  await a.sync(); await b.sync(); await a.sync();
  assert.deepEqual(Object.keys(g.files).sort(), ['talk2me-deniz.json', 'talk2me-isilcag.json']);
  assert.deepEqual([Object.keys(a.s.lessons), Object.keys(b.s.lessons)], [['r-a'], ['r-b']]);
});
test('herkese açık depo ve kötü anahtar reddedilir', async () => {
  const g = github({ isPrivate: false });
  await assert.rejects(dev(st({}), 'u/acik').sync(), /herkese açık/);
  await assert.rejects(dev(st({}), 'u/d', 'kotu').sync(), /geçersiz/);
  await assert.rejects(dev(st({}), '../x').sync(), /biçiminde/);
  assert.equal(g.puts(), 0);
});
