// firestore.rules denemeleri. Firestore Emulator açıkken çalışır:
//   java -jar cloud-firestore-emulator.jar --host 127.0.0.1 --port 8085
//   FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 node --test
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setupRules } from '../tools/fake-cloud.mjs';

const HOST = process.env.FIRESTORE_EMULATOR_HOST, P = 'demo-rules', SETUP = 'KURULUM_KODU';
const skip = HOST ? false : 'emülatör kapalı';
const DB = `projects/${P}/databases/(default)/documents`;
const b64 = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
const sha = (x) => createHash('sha256').update(x).digest('hex');
// Emülatör imzasız kimlik kabul eder.
function user(uid) {
  const t = Math.floor(Date.now() / 1000);
  return { uid, id: sha(uid), token: `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
    iss: `https://securetoken.google.com/${P}`, aud: P, auth_time: t, iat: t, exp: t + 3600, sub: uid, user_id: uid,
    email: `${uid}@gmail.com`, email_verified: true, firebase: { identities: {}, sign_in_provider: 'google.com' },
  })}.` };
}
const val = (v) => (v instanceof Date ? { timestampValue: v.toISOString() } : { stringValue: v });
const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, val(v)]));
async function api(who, method, path, body) {
  const r = await fetch(`http://${HOST}/v1/${DB}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(who && { Authorization: `Bearer ${who.token}` }) }, body: body && JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}
const get = async (who, path) => (await api(who, 'GET', path)).status;
const set = (path, o) => ({ update: { name: `${DB}${path}`, fields: fields(o) } });
const del = (path) => ({ delete: `${DB}${path}` });
const commit = async (who, ...writes) => (await api(who, 'POST', ':commit', { writes })).status;

const later = (days) => new Date(Date.now() + days * 864e5);
const ali = user('uidAli'), eda = user('uidEda'), can = user('uidCan');
const member = (u, code) => set(`/members/${u.id}`, { code });
const setup = (u, code = SETUP) => commit(u, member(u, code));
const invite = (who, code, until = later(7)) => commit(who, set(`/invites/${code}`, { until }));
const join = (u, code) => commit(u, member(u, code), del(`/invites/${code}`));
const records = (u) => `/users/${u.id}`;

before(async () => {
  if (skip) return;
  const content = setupRules(SETUP);
  const r = await fetch(`http://${HOST}/emulator/v1/projects/${P}:securityRules`, { method: 'PUT', body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content }] } }) });
  assert.equal(r.status, 200, await r.text());
});
beforeEach(() => !skip && fetch(`http://${HOST}/emulator/v1/${DB}`, { method: 'DELETE' }));

test('yayındaki kurallarda kurulum kodu kimseyi üye yapmaz', () => {
  const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8').replace(/\/\/.*/g, '');
  assert.deepEqual(rules.split(/(?=function |match )/).filter((x) => x.includes(SETUP)).map((x) => x.slice(0, 16)), ['function owner()']);
});

test('kurulum: yalnızca kurulum kodunu bilen yönetici olur', { skip }, async () => {
  assert.equal(await setup(ali, 'tahmin'), 403);
  assert.equal(await commit(null, member(ali, SETUP)), 403);
  assert.equal(await commit(ali, member(eda, SETUP)), 403, 'başkası adına');
  assert.equal(await setup(ali), 200);
  assert.equal(await get(ali, `/members/${ali.id}`), 200);
  assert.equal(await commit(ali, set('/app/shared', { key: 'gizli' })), 200);
});

test('belge adı kimliğin SHA-256 özetidir; kimliğin kendisi ya da başka biçimi geçmez', { skip }, async () => {
  for (const id of [ali.uid, ali.id.toUpperCase(), sha(ali.uid.toLowerCase()), sha('uidAli@gmail.com')]) assert.equal(await commit(ali, set(`/members/${id}`, { code: SETUP })), 403, id);
  assert.equal(await setup(ali), 200);
  assert.equal(await commit(ali, set(`/users/${ali.uid}`, { z: 'x' })), 403);
  assert.equal(await commit(ali, set(records(ali), { z: 'x' })), 200);
});

test('üye olmayan hiçbir şey göremez ve yazamaz', { skip }, async () => {
  await setup(ali);
  await commit(ali, set('/app/shared', { key: 'gizli' }));
  await commit(ali, set(records(ali), { z: 'kayıt' }));
  for (const who of [null, eda]) {
    for (const path of ['/app/shared', '/app/owner', records(ali), records(eda), '/users', `/members/${ali.id}`, '/members', '/invites', '/baska/belge']) assert.equal(await get(who, path), 403, path);
    assert.equal(await commit(who, set('/app/shared', { key: 'x' })), 403);
    assert.equal(await commit(who, set(records(ali), { z: 'x' })), 403);
    assert.equal(await commit(who, set(records(eda), { z: 'x' })), 403);
    assert.equal(await commit(who, member(eda, 'x')), 403);
    assert.equal(await invite(who, 'KOD'), 403);
    for (const path of [records(ali), `/members/${ali.id}`, '/app/shared']) assert.equal(await commit(who, del(path)), 403, path);
  }
  assert.equal(await get(eda, `/members/${eda.id}`), 404, 'kendi üyeliğini sorabilir');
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
  for (const who of [null, eda]) assert.equal(await commit(who, del('/invites/KOD1')), 403, 'üye olmadan silemez');
  assert.equal(await commit(eda, member(can, 'KOD1'), del('/invites/KOD1')), 403, 'başkası adına');
  assert.equal(await commit(eda, set(`/members/${eda.id}`, { code: 'KOD1', ad: 'Eda' }), del('/invites/KOD1')), 403, 'fazladan alan');
  assert.equal(await commit(eda, member(eda, 'KOD1'), del('/invites/KOD1'), del('/invites/ESKI')), 403, 'başka daveti de silemez');
  assert.equal(await join(eda, 'KOD1'), 200);
  assert.equal(await join(can, 'KOD1'), 403, 'ikinci kullanım');
  assert.equal(await get(can, `/members/${can.id}`), 404);
});

test('üye ortak anahtarı okur, değiştiremez; kayıtlar yalnızca sahibine açık', { skip }, async () => {
  await setup(ali);
  await commit(ali, set('/app/shared', { key: 'gizli' }));
  await invite(ali, 'KOD1');
  await invite(ali, 'KOD2');
  await join(eda, 'KOD1');
  assert.equal((await api(eda, 'GET', '/app/shared')).body.fields.key.stringValue, 'gizli');
  assert.equal(await commit(eda, set('/app/shared', { key: 'x' })), 403);
  assert.equal(await commit(eda, member(eda, 'yonetici')), 403);
  assert.equal(await invite(eda, 'KOD3'), 403);
  assert.equal(await commit(eda, del('/invites/KOD2')), 403);
  assert.equal(await commit(eda, set(records(eda), { z: 'eda kaydı' })), 200);
  assert.equal(await commit(ali, set(records(ali), { z: 'ali kaydı' })), 200);
  assert.equal(await get(eda, records(eda)), 200);
  assert.equal(await get(eda, records(ali)), 403, 'üye yöneticininkini göremez');
  assert.equal(await get(ali, records(eda)), 403, 'yönetici üyeninkini göremez');
  assert.equal(await commit(ali, set(records(eda), { z: 'x' })), 403);
  assert.equal(await get(ali, '/users'), 403);
  assert.equal(await get(eda, `/members/${eda.id}`), 200);
  assert.equal(await get(eda, `/members/${ali.id}`), 403);
  for (const path of ['/members', '/invites']) assert.equal(await get(eda, path), 403);
  assert.equal(await commit(eda, del(`/members/${ali.id}`)), 403);
  const list = await api(ali, 'GET', '/members');
  assert.deepEqual(list.body.documents.map((d) => d.name.split('/').pop()).sort(), [ali.id, eda.id].sort());
});

test('çıkarılan üye her şeye erişimini kaybeder, yeni davetle kayıtlarına döner', { skip }, async () => {
  await setup(ali);
  await commit(ali, set('/app/shared', { key: 'gizli' }));
  await invite(ali, 'KOD1');
  await join(eda, 'KOD1');
  await commit(eda, set(records(eda), { z: 'eski kayıt' }));
  assert.equal(await commit(ali, del(`/members/${eda.id}`)), 200);
  assert.equal(await get(eda, '/app/shared'), 403);
  assert.equal(await get(eda, records(eda)), 403);
  assert.equal(await commit(eda, member(eda, 'KOD1')), 403);
  await invite(ali, 'KOD2');
  assert.equal(await join(eda, 'KOD2'), 200);
  assert.equal((await api(eda, 'GET', records(eda))).body.fields.z.stringValue, 'eski kayıt');
});

test('yazma koşulları: araya giren cihaz fark edilir', { skip }, async () => {
  await setup(ali);
  const write = (z, currentDocument) => api(ali, 'POST', ':commit', { writes: [{ ...set(records(ali), { z }), currentDocument }] });
  assert.equal((await write('1', { exists: false })).status, 200);
  const taken = await write('2', { exists: false });
  assert.deepEqual([taken.status, taken.body.error.status], [409, 'ALREADY_EXISTS']);
  const { updateTime } = (await api(ali, 'GET', records(ali))).body;
  assert.equal((await write('2', { updateTime })).status, 200);
  const stale = await write('3', { updateTime });
  assert.deepEqual([stale.status, stale.body.error.status], [400, 'FAILED_PRECONDITION']);
});
