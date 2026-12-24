import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CLOUD, slug, CloudError } from '../public/cloud.js';
import { EMPTY } from '../public/sync.js';
import { fakeCloud } from '../tools/fake-cloud.mjs';

test('kullanıcı adı: büyük harf, boşluk ve Türkçe harfler aynı hesabı gösterir', () => {
  for (const x of ['Ayşe Nur', 'aysenur', 'AYŞE NUR', ' ayşe.nur ']) assert.equal(slug(x), 'aysenur');
  assert.equal(slug('IŞIL Çağrı İĞÜÖ'), 'isilcagriiguo');
  assert.equal(slug('李 !'), '');
});
test('hata kodları Türkçe açıklanır', () => {
  assert.match(new CloudError('EMAIL_EXISTS').message, /alınmış/);
  assert.match(new CloudError('BASKA').message, /BASKA/);
});

// Kalanı gerçek kurallarla: rules.test.mjs başındaki açıklamaya bak.
const HOST = process.env.FIRESTORE_EMULATOR_HOST, P = 'demo-cloud', skip = HOST ? false : 'emülatör kapalı';
const SETUP = 'KUR-DENEME-KODU';
const real = globalThis.fetch;
let google;
// Her cihaz modülün kendi kopyasını (kendi oturumunu) kullanır.
let copies = 0;
const device = async () => { const m = await import(`../public/cloud.js?${++copies}`); Object.assign(m.CLOUD, { project: P, key: 'web' }); return m; };

before(async () => {
  if (skip) return;
  const content = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8').replaceAll('KURULUM_KODU', SETUP);
  const r = await real(`http://${HOST}/emulator/v1/projects/${P}:securityRules`, { method: 'PUT', body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content }] } }) });
  assert.equal(r.status, 200, await r.text());
});
beforeEach(async () => {
  if (skip) return;
  google = fakeCloud(HOST, P);
  globalThis.fetch = google.fetch; // gerçek Google'a hiçbir istek gitmez
  await real(`http://${HOST}/emulator/v1/projects/${P}/databases/(default)/documents`, { method: 'DELETE' });
});
async function owner() {
  const a = await device();
  await a.signUp('Ali', 'gizli-1');
  await a.join('Ali', SETUP);
  return a;
}

test('yönetici hesabı, ortak anahtar, davet ve üyelik', { skip }, async () => {
  const a = await owner();
  assert.equal(await a.isOwner(), true);
  assert.equal(await a.membership('ali'), 'Ali');
  assert.equal(await a.sharedKey(), '');
  await a.shareKey('ortak-anahtar');
  const code = await a.invite();
  assert.match(code, /^[A-Z2-9]{12}$/);

  const e = await device();
  assert.equal(await e.inviteOk('YANLISKOD123'), false);
  assert.equal(await e.inviteOk('a/b'), false);
  assert.equal(await e.inviteOk(code), true);
  await e.signUp('Eda', 'gizli-2');
  assert.equal(await e.membership('Eda'), '');
  await assert.rejects(e.join('Eda', 'YANLISKOD123'), (x) => x.code === 'INVITE');
  await e.join('Eda', code);
  assert.equal(await e.inviteOk(code), false);
  assert.equal(await e.isOwner(), false);
  assert.equal(await e.sharedKey(), 'ortak-anahtar');
  assert.deepEqual(await a.members(), [{ slug: 'ali', name: 'Ali' }, { slug: 'eda', name: 'Eda' }]);
  await a.removeMember('eda');
  await assert.rejects(e.sharedKey(), (x) => x.code === 'PERMISSION_DENIED');
});

test('kayıtlar: sıkıştırılmış yazılır, aynen okunur, eski sürümün üstüne yazılmaz', { skip }, async () => {
  const a = await owner();
  assert.equal(await a.loadRecords('ali'), null);
  const state = { ...structuredClone(EMPTY), titles: Array.from({ length: 3000 }, (_, i) => ({ t: `Başlık ğüşıöç ${i}`, at: i })) };
  assert.equal(await a.saveRecords('ali', state), true);
  const first = await a.loadRecords('ali');
  assert.deepEqual(first.state, state);
  assert.equal(await a.saveRecords('ali', EMPTY), false, 'var olan kaydı yok sanıp ezmez');
  assert.equal(await a.saveRecords('ali', EMPTY, first.tag), true);
  assert.equal(await a.saveRecords('ali', state, first.tag), false, 'eski sürümle yazamaz');
  await assert.rejects(a.loadRecords('eda'), (x) => x.code === 'PERMISSION_DENIED');
});

test('oturum: süresi dolunca kendiliğinden yenilenir, şifre değişince öbür cihaz düşer', { skip }, async () => {
  const a = await owner(), kept = [];
  const b = await device(), { uid, refresh } = await b.signIn('ALİ', 'gizli-1');
  const c = await device();
  c.resume({ uid, refresh }, (r) => kept.push(r));
  assert.deepEqual(await Promise.all([c.sharedKey(), c.isOwner(), c.membership('ali')]), ['', true, 'Ali']);
  assert.equal(google.calls.filter((x) => x === 'POST token').length, 1, 'aynı anda tek yenileme');
  assert.deepEqual(kept, [refresh]);
  await assert.rejects(a.changePassword('ali', 'yanlış', 'yeni-sifre'), (x) => x.code === 'INVALID_LOGIN_CREDENTIALS');
  await a.changePassword('ali', 'gizli-1', 'yeni-sifre');
  assert.equal(await a.isOwner(), true);
  const d = await device();
  d.resume({ uid, refresh }, () => {});
  await assert.rejects(d.sharedKey(), (x) => x.code === 'SESSION');
  await assert.rejects(d.signIn('ali', 'gizli-1'), /yanlış/);
  await d.signIn('ali', 'yeni-sifre');
  assert.equal(await d.isOwner(), true);
});
