// Denemeler için sahte Google girişi. Firestore istekleri yerel emülatöre gider, yani güvenlik kuralları gerçektir.
import { readFileSync } from 'node:fs';

const real = globalThis.fetch;
const jwt = (x) => `${[{ alg: 'none', typ: 'JWT' }, x].map((p) => Buffer.from(JSON.stringify(p)).toString('base64url')).join('.')}.`;

// Yayındaki kurallarda kurulum koduyla üye olunamaz. Denemeler yönetici kaydıyla başladığı için burada o yol açılır.
export function setupRules(code) {
  const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
  const open = rules.replace(/(function invited\(code\) \{\s+return )([^;]+);/, "$1code == 'KURULUM_KODU' || ($2);");
  if (open === rules) throw new Error('firestore.rules içinde invited() bulunamadı');
  return open.replaceAll('KURULUM_KODU', code);
}

export const CLIENT = 'deneme.apps.googleusercontent.com';
export function fakeCloud(host, project) {
  const users = new Map(); // Google hesabı (e-posta) → { uid, refresh }
  const used = new Set();
  let n = 0;
  const now = () => Math.floor(Date.now() / 1000);
  const session = (email, { uid }) => jwt({ iss: `https://securetoken.google.com/${project}`, aud: project, auth_time: now(), iat: now(), exp: now() + 3600, sub: uid, user_id: uid, email, firebase: { identities: { 'google.com': [uid], email: [email] }, sign_in_provider: 'google.com' } });
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fail = (message) => json(400, { error: { code: 400, message, status: 'INVALID_ARGUMENT' } });
  const fake = { users, life: '3600', calls: [],
    // Google'ın giriş sayfası: seçilen hesapla hangi adrese dönüleceği.
    page(url, { name, email } = {}) {
      const q = Object.fromEntries(new URL(url).searchParams);
      const back = !email ? { error: 'access_denied' } : { id_token: jwt({ iss: 'https://accounts.google.com', aud: q.client_id, sub: email, email, email_verified: true, name, nonce: q.nonce, iat: now(), exp: now() + 3600, jti: ++n }), authuser: 0, prompt: 'none' };
      return `${q.redirect_uri}#${new URLSearchParams({ state: q.state, ...back })}`;
    },
    async fetch(url, { method = 'GET', headers = {}, body, referrerPolicy } = {}) {
      const u = new URL(url);
      fake.calls.push(`${method} ${u.pathname.split(/[/:]/).pop()}`);
      if (u.host === 'firestore.googleapis.com') return real(`http://${host}${u.pathname}${u.search}`, { method, headers, body });
      // Gerçekteki gibi: web anahtarı siteye kilitlidir, adresini göndermeyen istek geri çevrilir.
      if (referrerPolicy !== 'strict-origin') return json(403, { error: { code: 403, message: 'Requests from referer <empty> are blocked.', status: 'PERMISSION_DENIED' } });
      if (u.host === 'securetoken.googleapis.com') {
        const refresh = new URLSearchParams(String(body)).get('refresh_token');
        const [email, x] = [...users].find(([, v]) => v.refresh === refresh) ?? [];
        return x ? json(200, { id_token: session(email, x), refresh_token: refresh, user_id: x.uid, expires_in: '3600' }) : fail('TOKEN_EXPIRED');
      }
      if (!u.pathname.endsWith(':signInWithIdp')) return fail('OPERATION_NOT_ALLOWED');
      const b = JSON.parse(body), post = new URLSearchParams(b.postBody), token = post.get('id_token');
      const c = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
      if (post.get('providerId') !== 'google.com' || !b.requestUri || !b.returnSecureToken || c.aud !== CLIENT) return fail('INVALID_IDP_RESPONSE : The supplied auth credential is malformed.');
      if (used.has(token)) return fail('MISSING_OR_INVALID_NONCE : Duplicate credential received.');
      used.add(token);
      if (!users.has(c.email)) users.set(c.email, { uid: `Uid${++n}`, refresh: `r${++n}` });
      const x = users.get(c.email);
      return json(200, { providerId: 'google.com', localId: x.uid, email: c.email, displayName: c.name, idToken: session(c.email, x), refreshToken: x.refresh, expiresIn: fake.life });
    } };
  return fake;
}
