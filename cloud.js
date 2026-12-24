// Firebase'e SDK'sız erişim: giriş (Identity Toolkit) ve kayıtlar (Firestore).
// Bu iki değer gizli değildir, sitede görünmeleri normaldir; neyin kime açık olduğunu firestore.rules belirler.
import { base64 } from './logic.js';

export const CLOUD = { project: 'talk2me-93701', key: 'AIzaSyDQoKrPbYS9KGxmK48J-84UmOAnJqBt8sc' };
const ID = 'https://identitytoolkit.googleapis.com/v1/accounts:', TOKEN = 'https://securetoken.googleapis.com/v1/token', STORE = 'https://firestore.googleapis.com/v1/';
export const SETUP = 'KUR-'; // yönetici hesabını açan kod böyle başlar

// "Ayşe Nur" ile "aysenur" aynı hesaptır.
export const slug = (name) => name.toLocaleLowerCase('tr').replace(/ı/g, 'i').normalize('NFD').replace(/[^a-z0-9]+/g, '');
// Firebase kullanıcı adı yerine e-posta ister. example.com kimseye verilmez, yani bu adresler kimsenin olamaz.
const mail = (name) => `${slug(name)}@talk2me.example.com`;

const WRONG = 'Kullanıcı adı ya da şifre yanlış. Şifreni unuttuysan seni davet eden kişiye haber ver.';
const TEXT = {
  INVALID_LOGIN_CREDENTIALS: WRONG, EMAIL_NOT_FOUND: WRONG, INVALID_PASSWORD: WRONG,
  EMAIL_EXISTS: 'Bu kullanıcı adı alınmış. Senin değilse başka bir ad seç, seninse şifreni kontrol et.',
  WEAK_PASSWORD: 'Şifre en az 6 karakter olsun.',
  TOO_MANY_ATTEMPTS_TRY_LATER: 'Çok fazla deneme oldu. Birkaç dakika sonra yeniden dene.',
  USER_DISABLED: 'Bu hesap kapatılmış.',
  INVITE: 'Davet geçersiz, kullanılmış ya da süresi dolmuş. Yeni bir davet iste.',
  NOT_MEMBER: 'Bu hesabın üyeliği yok. Davet kodunu yazıp “Hesap aç”a dokun.',
  SESSION: 'Oturumun kapandı, yeniden giriş yap.',
  PERMISSION_DENIED: 'Bu hesabın erişimi kapatılmış. Seni davet eden kişiye sor.',
  OPERATION_NOT_ALLOWED: 'Firebase’de e-posta/şifre ile giriş açılmamış.', CONFIGURATION_NOT_FOUND: 'Firebase’de giriş sistemi açılmamış.',
};
export class CloudError extends Error {
  constructor(code) { super(TEXT[code] ?? `Sunucu isteği kabul etmedi (${code}).`); this.code = code; }
}

async function call(url, body, headers) {
  const form = body instanceof URLSearchParams;
  const res = await fetch(url, {
    cache: 'no-store', signal: AbortSignal.timeout?.(20000), headers: { ...(body && !form && { 'Content-Type': 'application/json' }), ...headers },
    ...(body && { method: 'POST', body: form ? body : JSON.stringify(body) }),
  });
  const out = await res.json().catch(() => ({}));
  if (res.ok) return out;
  // Giriş servisi kodu iletinin başında, Firestore status alanında verir.
  throw new CloudError(/^[A-Z][A-Z_]{4,}/.exec(out.error?.message)?.[0] ?? out.error?.status ?? res.status);
}

/* ---------- Giriş ---------- */

let auth = null; // { uid, refresh, id, until }: id bir saat geçerlidir, refresh ile yenilenir
let renewing = null, saved = () => {};
const keep = (o) => {
  auth = { uid: o.localId ?? o.user_id, refresh: o.refreshToken ?? o.refresh_token, id: o.idToken ?? o.id_token, until: Date.now() + (Number(o.expiresIn ?? o.expires_in) - 300) * 1000 };
  saved(auth.refresh);
  return { uid: auth.uid, refresh: auth.refresh };
};
export function resume({ uid, refresh }, onRefresh) {
  auth ??= { uid, refresh, id: '', until: 0 };
  saved = onRefresh;
}
const enter = async (op, name, password) => keep(await call(`${ID}${op}?key=${CLOUD.key}`, { email: mail(name), password, returnSecureToken: true }));
export const signIn = (name, password) => enter('signInWithPassword', name, password);
export const signUp = (name, password) => enter('signUp', name, password);
export async function changePassword(name, old, password) {
  await signIn(name, old); // Google yeni girilmiş bir oturum ister
  keep(await call(`${ID}update?key=${CLOUD.key}`, { idToken: auth.id, password, returnSecureToken: true }));
}
async function renew() {
  try {
    keep(await call(`${TOKEN}?key=${CLOUD.key}`, new URLSearchParams({ grant_type: 'refresh_token', refresh_token: auth.refresh })));
    return auth.id;
  } catch (e) {
    throw ['TOKEN_EXPIRED', 'USER_NOT_FOUND', 'USER_DISABLED', 'INVALID_REFRESH_TOKEN'].includes(e.code) ? new CloudError('SESSION') : e;
  }
}
const bearer = async () => ({ Authorization: `Bearer ${Date.now() < auth.until ? auth.id : await (renewing ??= renew().finally(() => { renewing = null; }))}` });

/* ---------- Belgeler ---------- */

const docs = (path) => `projects/${CLOUD.project}/databases/(default)/documents${path}`;
const text = (o) => Object.fromEntries(Object.entries(o).map(([k, stringValue]) => [k, { stringValue }]));
const put = (path, fields, currentDocument) => ({ update: { name: docs(path), fields }, currentDocument });
const commit = async (...writes) => call(STORE + docs(':commit'), { writes }, await bearer());
async function read(path, open) {
  try { return await call(STORE + docs(path), null, open ? {} : await bearer()); } catch (e) {
    if (e.code === 'NOT_FOUND') return null;
    throw e;
  }
}

/* ---------- Üyelik ve davet ---------- */

// Davet giriş yapmadan da sorulur; geçersizse boşuna hesap açılmaz.
export const inviteOk = async (code) => /^[\w-]{8,40}$/.test(code) && Date.parse((await read(`/invites/${code}`, true))?.fields.until.timestampValue) > Date.now();
// Üyelik yazılırken davet aynı işlemde silinir; kurallar bunu şart koşar.
export async function join(name, code) {
  const { uid } = auth, first = code.startsWith(SETUP);
  try {
    await commit(put(`/members/${slug(name)}`, text({ uid, name, code })), first ? put('/app/owner', text({ uid, code })) : { delete: docs(`/invites/${code}`) });
  } catch (e) { throw e.code === 'PERMISSION_DENIED' ? new CloudError('INVITE') : e; }
}
// Üyenin görünen adı; üye değilse ''.
export async function membership(name) {
  const f = (await read(`/members/${slug(name)}`))?.fields;
  return f?.uid.stringValue === auth.uid ? f.name.stringValue : '';
}
export const isOwner = () => read('/app/owner').then(Boolean, (e) => { if (e.code === 'PERMISSION_DENIED') return false; throw e; });

export async function invite() {
  const code = Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[x % 32]).join('');
  await commit(put(`/invites/${code}`, { until: { timestampValue: new Date(Date.now() + 7 * 864e5).toISOString() } }));
  return code;
}
export const members = async () => ((await read('/members?pageSize=300')).documents ?? []).map((d) => ({ slug: d.name.split('/').pop(), name: d.fields.name.stringValue }));
export const removeMember = (id) => commit({ delete: docs(`/members/${id}`) });

/* ---------- Ortak anahtar ve kayıtlar ---------- */

export const sharedKey = async () => (await read('/app/shared'))?.fields.key.stringValue ?? '';
export const shareKey = (key) => commit(put('/app/shared', text({ key })));

// Kayıtlar sıkıştırılmış tek belgede durur; Firebase konsolunda da okunur hâlde görünmez.
const stream = (data, kind) => new Response(new Blob([data]).stream().pipeThrough(kind));
const zip = async (state) => base64(new Uint8Array(await stream(JSON.stringify(state), new CompressionStream('gzip')).arrayBuffer()));
const unzip = (b64) => stream(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), new DecompressionStream('gzip')).json();

export async function loadRecords(id) {
  const d = await read(`/users/${id}`);
  return d && { state: await unzip(d.fields.z.bytesValue), tag: d.updateTime };
}
// tag: okunan sürüm. false dönerse arada öbür cihaz yazmıştır.
export async function saveRecords(id, state, tag) {
  try {
    await commit(put(`/users/${id}`, { z: { bytesValue: await zip(state) } }, tag ? { updateTime: tag } : { exists: false }));
    return true;
  } catch (e) {
    if (['FAILED_PRECONDITION', 'ALREADY_EXISTS', 'ABORTED', 'NOT_FOUND'].includes(e.code)) return false;
    throw e;
  }
}
