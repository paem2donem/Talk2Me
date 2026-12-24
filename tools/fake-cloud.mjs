// Denemeler için sahte Google girişi. Firestore istekleri yerel emülatöre gider, yani güvenlik kuralları gerçektir.
const real = globalThis.fetch;
const b64 = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');

export function fakeCloud(host, project) {
  const users = new Map(); // e-posta → { uid, password, refresh }
  let n = 0;
  const jwt = (email, uid) => {
    const t = Math.floor(Date.now() / 1000);
    return `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ iss: `https://securetoken.google.com/${project}`, aud: project, auth_time: t, iat: t, exp: t + 3600, sub: uid, user_id: uid, email, firebase: { identities: { email: [email] }, sign_in_provider: 'password' } })}.`;
  };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fail = (message) => json(400, { error: { code: 400, message, status: 'INVALID_ARGUMENT' } });
  const fake = { users, life: '3600', calls: [], async fetch(url, { method = 'GET', headers = {}, body } = {}) {
    const u = new URL(url);
    fake.calls.push(`${method} ${u.pathname.split(/[/:]/).pop()}`);
    if (u.host === 'firestore.googleapis.com') return real(`http://${host}${u.pathname}${u.search}`, { method, headers, body });
    if (u.host === 'securetoken.googleapis.com') {
      const refresh = new URLSearchParams(String(body)).get('refresh_token');
      const [email, x] = [...users].find(([, v]) => v.refresh === refresh) ?? [];
      return x ? json(200, { id_token: jwt(email, x.uid), refresh_token: refresh, user_id: x.uid, expires_in: '3600' }) : fail('TOKEN_EXPIRED');
    }
    const op = u.pathname.split(':')[1], b = JSON.parse(body);
    const issue = (email) => { const x = users.get(email); return json(200, { localId: x.uid, email, idToken: jwt(email, x.uid), refreshToken: x.refresh, expiresIn: fake.life }); };
    if (op === 'signUp') {
      if (users.has(b.email)) return fail('EMAIL_EXISTS');
      if (b.password.length < 6) return fail('WEAK_PASSWORD : Password should be at least 6 characters');
      users.set(b.email, { uid: `u${++n}`, password: b.password, refresh: `r${++n}` });
      return issue(b.email);
    }
    if (op === 'signInWithPassword') return users.get(b.email)?.password === b.password ? issue(b.email) : fail('INVALID_LOGIN_CREDENTIALS');
    if (op === 'update') {
      const { email } = JSON.parse(Buffer.from(b.idToken.split('.')[1], 'base64url')), x = users.get(email);
      Object.assign(x, { password: b.password, refresh: `r${++n}` }); // öbür cihazların oturumu düşer
      return issue(email);
    }
    return fail('OPERATION_NOT_ALLOWED');
  } };
  return fake;
}
