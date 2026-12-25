// Firebase'e SDK'sız erişim: Google ile giriş (Identity Toolkit) ve kayıtlar (Firestore).
// Bu değerler gizli değildir, sitede görünmeleri normaldir; neyin kime açık olduğunu firestore.rules belirler.
// Web anahtarı ayrıca Google Cloud'da kilitlidir: yalnızca bu sitenin adresinden ve yalnızca giriş için çalışır.
import { base64 } from './logic.js';

export const CLOUD = { project: 'talk2me-93701', key: 'AIzaSyDQoKrPbYS9KGxmK48J-84UmOAnJqBt8sc', google: '673350906859-lqhickvrpd6n0usi3jq29flnijs0gpk5.apps.googleusercontent.com' };
const ID = 'https://identitytoolkit.googleapis.com/v1/accounts:', TOKEN = 'https://securetoken.googleapis.com/v1/token', STORE = 'https://firestore.googleapis.com/v1/';
export const SETUP = 'KUR-'; // yönetici hesabını açan kod böyle başlar

const AGAIN = 'Google girişi tamamlanmadı, yeniden dene.';
const TEXT = {
  GOOGLE: AGAIN, INVALID_IDP_RESPONSE: AGAIN, MISSING_OR_INVALID_NONCE: AGAIN,
  TOO_MANY_ATTEMPTS_TRY_LATER: 'Çok fazla deneme oldu. Birkaç dakika sonra yeniden dene.',
  USER_DISABLED: 'Bu hesap kapatılmış.',
  INVITE: 'Davet geçersiz, kullanılmış ya da süresi dolmuş. Yeni bir davet iste.',
  SESSION: 'Oturumun kapandı, yeniden giriş yap.',
  ADDRESS: 'Google bu adresten girişi kabul etmedi. Spokenova’yı kendi adresinden aç; gizlilik eklentin varsa bu site için kapatıp yeniden dene.',
  PERMISSION_DENIED: 'Bu hesabın erişimi kapatılmış. Seni davet eden kişiye sor.',
  OPERATION_NOT_ALLOWED: 'Firebase’de Google ile giriş açılmamış.',
};
export class CloudError extends Error {
  constructor(code) { super(TEXT[code] ?? `Sunucu isteği kabul etmedi (${code}).`); this.code = code; }
}

async function call(url, body, headers, referrerPolicy) {
  const form = body instanceof URLSearchParams;
  const res = await fetch(url, {
    cache: 'no-store', referrerPolicy, signal: AbortSignal.timeout?.(20000), headers: { ...(body && !form && { 'Content-Type': 'application/json' }), ...headers },
    ...(body && { method: 'POST', body: form ? body : JSON.stringify(body) }),
  });
  const out = await res.json().catch(() => ({}));
  if (res.ok) return out;
  // Giriş servisi kodu iletinin başında, Firestore status alanında verir.
  throw new CloudError(/^[A-Z][A-Z_]{4,}/.exec(out.error?.message)?.[0] ?? out.error?.status ?? res.status);
}
// Web anahtarlı istek. Sayfa hiçbir yere adresini göndermez; kilit adrese baktığı için burada yalnızca kökü gider.
// Kilide takılmak üyelikten çıkarılmak değildir, o yüzden kodu ayrılır.
const keyed = (url, body) => call(`${url}?key=${CLOUD.key}`, body, {}, 'strict-origin').catch((e) => { throw e.code === 'PERMISSION_DENIED' ? new CloudError('ADDRESS') : e; });

/* ---------- Giriş ---------- */

// Kişi Firestore'da adıyla ya da e-postasıyla değil, kimliğinin bu özetiyle tanınır; firestore.rules da aynısını hesaplar.
export const hash = async (s) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))), (x) => x.toString(16).padStart(2, '0')).join('');

// Google'ın giriş sayfası. Hesap orada seçilir, back adresine #id_token=… ile dönülür; şifre bu siteye hiç gelmez.
export const googleUrl = (back, state, nonce) => `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
  client_id: CLOUD.google, redirect_uri: back, response_type: 'id_token', scope: 'openid email profile', prompt: 'select_account', state, nonce,
})}`;
function claims(jwt) {
  try { return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)))); } catch { return {}; }
}

let auth = null; // { who, refresh, token, until }: token bir saat geçerlidir, refresh ile yenilenir
let renewing = null, saved = () => {};
function keep(o) {
  Object.assign(auth, { refresh: o.refreshToken ?? o.refresh_token, token: o.idToken ?? o.id_token, until: Date.now() + (Number(o.expiresIn ?? o.expires_in) - 300) * 1000 });
  saved(auth.refresh);
}
export function resume({ id, refresh }, onRefresh) {
  auth ??= { who: id, refresh, token: '', until: 0 };
  saved = onRefresh;
}
// nonce: giderken üretilen sayı. Tutmuyorsa kimlik bu girişe ait değildir.
export async function signIn(jwt, nonce) {
  const c = claims(jwt);
  if (!nonce || c.nonce !== nonce) throw new CloudError('GOOGLE');
  const o = await keyed(`${ID}signInWithIdp`, { postBody: `${new URLSearchParams({ id_token: jwt, providerId: 'google.com' })}`, requestUri: 'http://localhost', returnSecureToken: true });
  auth = { who: await hash(o.localId) };
  keep(o);
  return { id: auth.who, name: c.name || c.email.split('@')[0], mail: c.email, refresh: auth.refresh };
}
async function renew() {
  try {
    keep(await keyed(TOKEN, new URLSearchParams({ grant_type: 'refresh_token', refresh_token: auth.refresh })));
    return auth.token;
  } catch (e) {
    throw ['TOKEN_EXPIRED', 'USER_NOT_FOUND', 'USER_DISABLED', 'INVALID_REFRESH_TOKEN'].includes(e.code) ? new CloudError('SESSION') : e;
  }
}
const bearer = async () => ({ Authorization: `Bearer ${Date.now() < auth.until ? auth.token : await (renewing ??= renew().finally(() => { renewing = null; }))}` });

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

// Davet giriş yapmadan da sorulur; geçersizse boşuna Google'a gidilmez.
export const inviteOk = async (code) => /^[\w-]{8,40}$/.test(code) && Date.parse((await read(`/invites/${code}`, true))?.fields.until.timestampValue) > Date.now();
// Üyelik yazılırken davet aynı işlemde silinir; kurallar bunu şart koşar.
export async function join(code) {
  try {
    await commit(put(`/members/${auth.who}`, text({ code })), ...(code.startsWith(SETUP) ? [] : [{ delete: docs(`/invites/${code}`) }]));
  } catch (e) { throw e.code === 'PERMISSION_DENIED' ? new CloudError('INVITE') : e; }
}
// Üye değilse null. Yönetici, kurulum koduyla üye olandır.
export async function membership() {
  const d = await read(`/members/${auth.who}`);
  return d && { owner: d.fields.code.stringValue.startsWith(SETUP) };
}

export async function invite() {
  const code = Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[x % 32]).join('');
  await commit(put(`/invites/${code}`, { until: { timestampValue: new Date(Date.now() + 7 * 864e5).toISOString() } }));
  return code;
}
// Kimin kim olduğu hiçbir belgede yazmaz; yönetici üyeleri katılma zamanıyla ayırt eder.
export const members = async () => ((await read('/members?pageSize=300')).documents ?? []).map((d) => ({ id: d.name.split('/').pop(), since: Date.parse(d.createTime) })).sort((a, b) => a.since - b.since);
export const removeMember = (id) => commit({ delete: docs(`/members/${id}`) });

/* ---------- Ortak anahtar ve kayıtlar ---------- */

export const sharedKey = async () => (await read('/app/shared'))?.fields.key.stringValue ?? '';
export const shareKey = (key) => commit(put('/app/shared', text({ key })));

// Kayıtlar sıkıştırılmış tek belgede durur; Firebase konsolunda da okunur hâlde görünmez.
const stream = (data, kind) => new Response(new Blob([data]).stream().pipeThrough(kind));
const zip = async (state) => base64(new Uint8Array(await stream(JSON.stringify(state), new CompressionStream('gzip')).arrayBuffer()));
const unzip = (b64) => stream(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), new DecompressionStream('gzip')).json();

export async function loadRecords() {
  const d = await read(`/users/${auth.who}`);
  return d && { state: await unzip(d.fields.z.bytesValue), tag: d.updateTime };
}
// tag: okunan sürüm. false dönerse arada öbür cihaz yazmıştır.
export async function saveRecords(state, tag) {
  try {
    await commit(put(`/users/${auth.who}`, { z: { bytesValue: await zip(state) } }, tag ? { updateTime: tag } : { exists: false }));
    return true;
  } catch (e) {
    if (['FAILED_PRECONDITION', 'ALREADY_EXISTS', 'ABORTED', 'NOT_FOUND'].includes(e.code)) return false;
    throw e;
  }
}
