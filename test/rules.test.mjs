// firestore.rules denemeleri. Firestore Emulator açıkken çalışır:
//   java -jar cloud-firestore-emulator.jar --host 127.0.0.1 --port 8085
//   FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 node --test
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HOST = process.env.FIRESTORE_EMULATOR_HOST, P = 'demo-rules', SETUP = 'KURULUM_KODU';
const skip = HOST ? false : 'emülatör kapalı';
const DB = `projects/${P}/databases/(default)/documents`;
const b64 = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
// Emülatör imzasız kimlik kabul eder.
function user(uid, name, domain = 'talk2me.example.com') {
  const t = Math.floor(Date.now() / 1000), email = `${name}@${domain}`;
  return { uid, name, token: `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
    iss: `https://securetoken.google.com/${P}`, aud: P, auth_time: t, iat: t, exp: t + 3600, sub: uid, user_id: uid,
    email, email_verified: false, firebase: { identities: { email: [email] }, sign_in_provider: 'password' },
  })}.` };
}
const val = (v) => (v instanceof Date ? { timestampValue: v.toISOString() } : { stringValue: v });
const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, val(v)]));
async function api(who, method, path, body) {
  const r = await fetch(`http://${HOST}/v1/${DB}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(who && { Authorization: `Bearer ${who.token ?? who}` }) }, body: body && JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}
const get = async (who, path) => (await api(who, 'GET', path)).status;
const set = (path, o) => ({ update: { name: `${DB}${path}`, fields: fields(o) } });
const del = (path) => ({ delete: `${DB}${path}` });
const commit = async (who, ...writes) => (await api(who, 'POST', ':commit', { writes })).status;

const later = (days) => new Date(Date.now() + days * 864e5);
const ali = user('u-ali', 'ali'), eda = user('u-eda', 'eda'), can = user('u-can', 'can');
const member = (u, code) => set(`/members/${u.name}`, { uid: u.uid, name: u.name, code });
const setup = (u, code = SETUP) => commit(u, member(u, code), set('/app/owner', { uid: u.uid, code }));
const invite = (who, code, until = later(7)) => commit(who, set(`/invites/${code}`, { until }));
const join = (u, code) => commit(u, member(u, code), del(`/invites/${code}`));

before(async () => {
  if (skip) return;
  const content = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
  const r = await fetch(`http://${HOST}/emulator/v1/projects/${P}:securityRules`, { method: 'PUT', body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content }] } }) });
  assert.equal(r.status, 200, await r.text());
});
beforeEach(() => !skip && fetch(`http://${HOST}/emulator/v1/${DB}`, { method: 'DELETE' }));

test('kurulum: yalnızca kurulum kodunu bilen yönetici olur', { skip }, async () => {
  assert.equal(await setup(ali, 'tahmin'), 403);
  assert.equal(await commit(null, set('/app/owner', { uid: 'x', code: SETUP })), 403);
  assert.equal(await commit(ali, set('/app/owner', { uid: 'u-baska', code: SETUP })), 403);
  assert.equal(await setup(ali), 200);
  assert.equal(await get(ali, '/app/owner'), 200);
  assert.equal(await commit(ali, set('/app/shared', { key: 'gizli' })), 200);
});

test('üye olmayan hiçbir şey göremez ve yazamaz', { skip }, async () => {
  await setup(ali);
  await commit(ali, set('/app/shared', { key: 'gizli' }));
  await commit(ali, set('/users/ali', { z: 'kayıt' }));
  for (const who of [null, eda, user('u-x', 'ali', 'kotu.example.com'), user('u-y', 'ali')]) {
    for (const path of ['/app/shared', '/app/owner', '/users/ali', '/users', '/members', '/invites', '/baska/belge']) assert.equal(await get(who, path), 403, path);
    assert.equal(await commit(who, set('/app/shared', { key: 'x' })), 403);
    assert.equal(await commit(who, set('/users/ali', { z: 'x' })), 403);
    assert.equal(await commit(who, set('/users/eda', { z: 'x' })), 403);
    assert.equal(await invite(who, 'KOD'), 403);
    assert.equal(await commit(who, del('/users/ali')), 403);
  }
});

test('davet: kodla bir kez üye olunur, süresi geçen ve silinmeyen kod işe yaramaz', { skip }, async () => {
  await setup(ali);
  assert.equal(await invite(ali, 'KOD1'), 200);
  assert.equal(await invite(ali, 'ESKI', later(-1)), 200);
  assert.equal(await get(null, '/invites/KOD1'), 200);
  assert.equal(await get(null, '/invites/YOK'), 404);
  assert.equal(await commit(eda, member(eda, 'KOD1')), 403, 'kod silinmeden');
  assert.equal(await commit(eda, member(eda, 'YOK')), 403, 'olmayan kod');
  assert.equal(await join(eda, 'ESKI'), 403, 'süresi geçmiş');
  assert.equal(await commit(eda, del('/invites/KOD1')), 403, 'üye olmadan silemez');
  assert.equal(await commit(eda, set('/members/can', { uid: 'u-eda', name: 'can', code: 'KOD1' }), del('/invites/KOD1')), 403, 'başkasının adı');
  assert.equal(await join(user('u-z', 'eda', 'kotu.example.com'), 'KOD1'), 403, 'başka alan adı');
  assert.equal(await commit(eda, set('/members/eda', { uid: 'u-ali', name: 'eda', code: 'KOD1' }), del('/invites/KOD1')), 403, 'başkasının kimliği');
  assert.equal(await commit(eda, set('/members/eda', { uid: 'u-eda', name: 'eda', code: 'KOD1', yonetici: 'evet' }), del('/invites/KOD1')), 403, 'fazladan alan');
  assert.equal(await commit(eda, set('/members/eda', { uid: 'u-eda', name: 'e'.repeat(21), code: 'KOD1' }), del('/invites/KOD1')), 403, 'uzun görünen ad');
  for (const name of ['ab', 'e.da', 'e'.repeat(21)]) assert.equal(await commit(user('u-q', name), set(`/members/${name}`, { uid: 'u-q', name: 'Q', code: 'KOD1' }), del('/invites/KOD1')), 403, name);
  assert.equal(await join(eda, 'KOD1'), 200);
  assert.equal(await join(can, 'KOD1'), 403, 'ikinci kullanım');
  assert.equal(await get(can, '/members/can'), 404);
});

test('üye ortak anahtarı okur, değiştiremez; kayıtlar yalnızca sahibine açık', { skip }, async () => {
  await setup(ali);
  await commit(ali, set('/app/shared', { key: 'gizli' }));
  await invite(ali, 'KOD1');
  await join(eda, 'KOD1');
  assert.equal((await api(eda, 'GET', '/app/shared')).body.fields.key.stringValue, 'gizli');
  assert.equal(await commit(eda, set('/app/shared', { key: 'x' })), 403);
  assert.equal(await commit(eda, set('/app/owner', { uid: 'u-eda', code: 'x' })), 403);
  assert.equal(await invite(eda, 'KOD2'), 403);
  assert.equal(await commit(eda, set('/users/eda', { z: 'eda kaydı' })), 200);
  assert.equal(await commit(ali, set('/users/ali', { z: 'ali kaydı' })), 200);
  assert.equal(await get(eda, '/users/eda'), 200);
  assert.equal(await get(eda, '/users/ali'), 403, 'üye yöneticininkini göremez');
  assert.equal(await get(ali, '/users/eda'), 403, 'yönetici üyeninkini göremez');
  assert.equal(await commit(ali, set('/users/eda', { z: 'x' })), 403);
  assert.equal(await get(ali, '/users'), 403);
  assert.equal(await get(eda, '/members/eda'), 200);
  assert.equal(await get(eda, '/members/ali'), 403);
  assert.equal(await get(eda, '/members'), 403);
  assert.equal(await commit(eda, del('/members/ali')), 403);
  const list = await api(ali, 'GET', '/members');
  assert.deepEqual(list.body.documents.map((d) => d.fields.name.stringValue), ['ali', 'eda']);
});

test('çıkarılan üye her şeye erişimini kaybeder', { skip }, async () => {
  await setup(ali);
  await commit(ali, set('/app/shared', { key: 'gizli' }));
  await invite(ali, 'KOD1');
  await join(eda, 'KOD1');
  await commit(eda, set('/users/eda', { z: 'kayıt' }));
  assert.equal(await commit(ali, del('/members/eda')), 200);
  assert.equal(await get(eda, '/app/shared'), 403);
  assert.equal(await get(eda, '/users/eda'), 403);
  assert.equal(await commit(eda, member(eda, 'KOD1')), 403);
});

test('şifresini unutan: hesabı silinip aynı adla açılınca yeni davetle eski kayıtlarına ulaşır', { skip }, async () => {
  await setup(ali);
  await invite(ali, 'KOD1');
  await join(eda, 'KOD1');
  await commit(eda, set('/users/eda', { z: 'eski kayıt' }));
  const again = user('u-eda-2', 'eda');
  assert.equal(await get(again, '/users/eda'), 403, 'davetsiz');
  await invite(ali, 'KOD2');
  assert.equal(await join(again, 'KOD2'), 200);
  assert.equal((await api(again, 'GET', '/users/eda')).body.fields.z.stringValue, 'eski kayıt');
  assert.equal(await get(eda, '/users/eda'), 403, 'eski kimlik artık geçmez');
});

test('yazma koşulları: araya giren cihaz fark edilir', { skip }, async () => {
  await setup(ali);
  const write = (z, currentDocument) => api(ali, 'POST', ':commit', { writes: [{ ...set('/users/ali', { z }), currentDocument }] });
  assert.equal((await write('1', { exists: false })).status, 200);
  const taken = await write('2', { exists: false });
  assert.deepEqual([taken.status, taken.body.error.status], [409, 'ALREADY_EXISTS']);
  const { updateTime } = (await api(ali, 'GET', '/users/ali')).body;
  assert.equal((await write('2', { updateTime })).status, 200);
  const stale = await write('3', { updateTime });
  assert.deepEqual([stale.status, stale.body.error.status], [400, 'FAILED_PRECONDITION']);
});
