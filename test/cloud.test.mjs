import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CloudError, googleUrl, hash } from '../public/cloud.js';
import { EMPTY } from '../public/sync.js';
import { fakeCloud, CLIENT } from '../tools/fake-cloud.mjs';

test('hata kodları Türkçe açıklanır', () => {
  assert.match(new CloudError('INVALID_IDP_RESPONSE').message, /yeniden dene/);
  assert.match(new CloudError('BASKA').message, /BASKA/);
});
test('kimliğin özeti SHA-256’dır', async () => {
  assert.equal(await hash('Uid1'), createHash('sha256').update('Uid1').digest('hex'));
});
test('Google adresi: yalnızca kimlik istenir, hesap her seferinde sorulur', () => {
  const u = new URL(googleUrl('https://ornek.test/spokenova/', 's1', 'n1')), q = Object.fromEntries(u.searchParams);
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.deepEqual({ ...q, client_id: '' }, { client_id: '', redirect_uri: 'https://ornek.test/spokenova/', response_type: 'id_token', scope: 'openid email profile', prompt: 'select_account', state: 's1', nonce: 'n1' });
});

// Kalanı gerçek kurallarla: rules.test.mjs başındaki açıklamaya bak.
const HOST = process.env.FIRESTORE_EMULATOR_HOST, P = 'demo-cloud', skip = HOST ? false : 'emülatör kapalı';
const SETUP = 'KUR-DENEME-KODU', ALI = { name: 'Ali Şen', email: 'ali.sen@gmail.com' }, EDA = { name: 'Eda Ak', email: 'eda.ak@gmail.com' };
const real = globalThis.fetch;
let google;
// Her cihaz modülün kendi kopyasını (kendi oturumunu) kullanır.
let copies = 0;
const device = async () => { const m = await import(`../public/cloud.js?${++copies}`); Object.assign(m.CLOUD, { project: P, key: 'web', google: CLIENT }); return m; };
const token = (m, who, nonce = 'n') => new URLSearchParams(new URL(google.page(m.googleUrl('https://ornek.test/', 's', nonce), who)).hash.slice(1)).get('id_token');
const signIn = (m, who) => m.signIn(token(m, who), 'n');

before(async () => {
  if (skip) return;
  const content = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8').replaceAll('KURULUM_KODU', SETUP);
  const r = await real(`http://${HOST}/emulator/v1/projects/${P}:securityRules`, { method: 'PUT', body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content }] } }) });
  assert.equal(r.status, 200, await r.text());
});
beforeEach(async () => {
  google = fakeCloud(HOST, P);
  globalThis.fetch = google.fetch; // gerçek Google'a hiçbir istek gitmez
  if (!skip) await real(`http://${HOST}/emulator/v1/projects/${P}/databases/(default)/documents`, { method: 'DELETE' });
});
async function owner() {
  const a = await device();
  await signIn(a, ALI);
  await a.join(SETUP);
  return a;
}

test('Google kimliği: bu girişe ait değilse kabul edilmez', async () => {
  const a = await device();
  const p = await signIn(a, ALI);
  assert.deepEqual({ ...p, refresh: '' }, { id: await hash(google.users.get(ALI.email).uid), name: 'Ali Şen', mail: 'ali.sen@gmail.com', refresh: '' });
  assert.equal((await signIn(a, { email: 'adsiz@gmail.com' })).name, 'adsiz');
  const n = google.calls.length;
  for (const nonce of ['baska', '', undefined]) await assert.rejects(a.signIn(token(a, ALI), nonce), (x) => x.code === 'GOOGLE');
  await assert.rejects(a.signIn('bozuk', 'n'), (x) => x.code === 'GOOGLE');
  assert.equal(google.calls.length, n, 'Firebase’e gönderilmez');
  const once = token(a, ALI);
  await a.signIn(once, 'n');
  await assert.rejects(a.signIn(once, 'n'), /yeniden dene/);
});

test('kilitli web anahtarı: adres yalnızca giriş isteklerinde gider, kilide takılan üyelikten çıkarılmış sayılmaz', async () => {
  const sent = [], none = async () => new Response('{"error":{"status":"NOT_FOUND"}}', { status: 404 });
  const net = (hide) => { globalThis.fetch = (u, o) => { sent.push([new URL(u).host.split('.')[0], o.referrerPolicy]); return u.includes('//firestore.') ? none() : google.fetch(u, hide ? { ...o, referrerPolicy: 'no-referrer' } : o); }; };
  net();
  const a = await device(), { id, refresh } = await signIn(a, ALI);
  const b = await device();
  b.resume({ id, refresh }, () => {});
  assert.equal(await b.membership(), null);
  assert.deepEqual(sent, [['identitytoolkit', 'strict-origin'], ['securetoken', 'strict-origin'], ['firestore', undefined]]);
  net(true); // adresi gizleyen eklenti ya da başka bir site
  await assert.rejects(signIn(a, ALI), (x) => x.code === 'ADDRESS' && /adresinden/.test(x.message));
  const c = await device();
  c.resume({ id, refresh }, () => {});
  await assert.rejects(c.membership(), (x) => x.code === 'ADDRESS');
});

test('yönetici hesabı, ortak anahtar, davet ve üyelik', { skip }, async () => {
  const a = await owner();
  assert.deepEqual(await a.membership(), { owner: true });
  assert.equal(await a.sharedKey(), '');
  await a.shareKey('ortak-anahtar');
  const code = await a.invite();
  assert.match(code, /^[A-Z2-9]{12}$/);

  const e = await device();
  assert.equal(await e.inviteOk('YANLISKOD123'), false);
  assert.equal(await e.inviteOk('a/b'), false);
  assert.equal(await e.inviteOk(code), true);
  const eda = await signIn(e, EDA);
  assert.equal(await e.membership(), null);
  await assert.rejects(e.sharedKey(), (x) => x.code === 'PERMISSION_DENIED');
  for (const wrong of ['YANLISKOD123', 'KUR-TAHMIN']) await assert.rejects(e.join(wrong), (x) => x.code === 'INVITE');
  await e.join(code);
  assert.equal(await e.inviteOk(code), false);
  assert.deepEqual(await e.membership(), { owner: false });
  assert.equal(await e.sharedKey(), 'ortak-anahtar');
  const list = await a.members();
  assert.deepEqual(list.map((m) => m.id), [await hash(google.users.get(ALI.email).uid), eda.id]);
  assert.ok(list.every((m) => Math.abs(Date.now() - m.since) < 60000));
  await a.removeMember(eda.id);
  await assert.rejects(e.sharedKey(), (x) => x.code === 'PERMISSION_DENIED');
});

test('Firestore’da kullanıcı yalnızca özetiyle durur: ad, e-posta ve kimlik hiçbir belgede geçmez', { skip }, async () => {
  const a = await owner(), e = await device();
  await signIn(e, EDA);
  await e.join(await a.invite());
  await a.shareKey('ortak-anahtar');
  await a.invite();
  for (const m of [a, e]) await m.saveRecords(EMPTY);
  const all = (await Promise.all(['app', 'invites', 'members', 'users'].map(async (c) => (await (await real(`http://${HOST}/v1/projects/${P}/databases/(default)/documents/${c}`, { headers: { Authorization: 'Bearer owner' } })).json()).documents))).flat();
  assert.equal(all.length, 6);
  const text = JSON.stringify(all).toLocaleLowerCase('tr');
  for (const x of ['ali', 'eda', 'şen', 'gmail', '@', ...[...google.users.values()].map((u) => u.uid.toLowerCase())]) assert.ok(!text.includes(x), x);
  assert.deepEqual(all.filter((d) => /\/(members|users)\//.test(d.name)).map((d) => /^[0-9a-f]{64}$/.test(d.name.split('/').pop())), [true, true, true, true]);
  assert.deepEqual(all.filter((d) => d.name.includes('/members/')).map((d) => Object.keys(d.fields)), [['code'], ['code']]);
});

test('kayıtlar: sıkıştırılmış yazılır, aynen okunur, eski sürümün üstüne yazılmaz', { skip }, async () => {
  const a = await owner();
  assert.equal(await a.loadRecords(), null);
  const state = { ...structuredClone(EMPTY), titles: Array.from({ length: 3000 }, (_, i) => ({ t: `Başlık ğüşıöç ${i}`, at: i })) };
  assert.equal(await a.saveRecords(state), true);
  const first = await a.loadRecords();
  assert.deepEqual(first.state, state);
  assert.equal(await a.saveRecords(EMPTY), false, 'var olan kaydı yok sanıp ezmez');
  assert.equal(await a.saveRecords(EMPTY, first.tag), true);
  assert.equal(await a.saveRecords(state, first.tag), false, 'eski sürümle yazamaz');
});

test('aynı Google hesabı ikinci cihazda aynı kayıtları açar', { skip }, async () => {
  const a = await owner(), b = await device();
  await a.saveRecords({ ...EMPTY, titles: [{ t: 'Ortak', at: 1 }] });
  await signIn(b, ALI);
  assert.deepEqual(await b.membership(), { owner: true });
  assert.equal((await b.loadRecords()).state.titles[0].t, 'Ortak');
});

test('oturum: süresi dolunca kendiliğinden yenilenir, Google kapatınca yeniden giriş ister', { skip }, async () => {
  await owner();
  const kept = [], b = await device(), { id, refresh } = await signIn(b, ALI);
  const c = await device();
  c.resume({ id, refresh }, (r) => kept.push(r));
  assert.deepEqual(await Promise.all([c.sharedKey(), c.membership(), c.loadRecords()]), ['', { owner: true }, null]);
  assert.equal(google.calls.filter((x) => x === 'POST token').length, 1, 'aynı anda tek yenileme');
  assert.deepEqual(kept, [refresh]);
  google.users.get(ALI.email).refresh = 'yeni';
  const d = await device();
  d.resume({ id, refresh }, () => {});
  await assert.rejects(d.sharedKey(), (x) => x.code === 'SESSION');
});
