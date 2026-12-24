// Cihazlar arası eşitleme: kullanıcının GİZLİ GitHub deposundaki, profiline ait dosya üzerinden.
// Birleştirme kayıpsızdır; iki cihaz aynı anda değiştirse de sonuç aynıdır.

// Aynı depoyu iki kişi kullansa bile kayıtlar karışmasın diye her profilin dosyası ayrıdır.
export const syncFile = (name) => `talk2me-${name.toLocaleLowerCase('tr').replace(/ı/g, 'i').normalize('NFD').replace(/[^\p{L}\p{N}]+/gu, '')}.json`;
export const EMPTY = { v: 1, days: {}, mistakes: [], words: [], titles: [], deleted: {}, lessons: {} };
export const LIST_KEYS = { mistakes: 'right', words: 'w', titles: 't' };
const CAPS = { mistakes: 50, words: 40, titles: 80 };

export const canonical = (x) => JSON.stringify(x, (_, v) =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v);

export function mergeList(a, b, key, cap) {
  const map = new Map();
  for (const x of [...a, ...b]) {
    const id = x[key].toLowerCase(), old = map.get(id);
    if (!old || (x.at ?? 0) > (old.at ?? 0) || ((x.at ?? 0) === (old.at ?? 0) && canonical(x) > canonical(old))) map.set(id, x);
  }
  const id = (x) => x[key].toLowerCase();
  return [...map.values()].sort((x, y) => (y.at ?? 0) - (x.at ?? 0) || (id(x) < id(y) ? -1 : 1)).slice(0, cap);
}

const doneTime = (l, k) => l.doneAt?.[k] ?? (l.done?.[k] ? 1 : 0);
export function mergeLesson(a, b) {
  const [n, o] = a.at > b.at || (a.at === b.at && canonical(a) >= canonical(b)) ? [a, b] : [b, a];
  const out = { ...o, ...n, reads: { ...o.reads }, done: {}, doneAt: {} };
  for (const [k, r] of Object.entries(n.reads ?? {})) if (!out.reads[k] || (r.at ?? 0) >= (out.reads[k].at ?? 0)) out.reads[k] = r;
  for (const k of new Set([...Object.keys(a.done ?? {}), ...Object.keys(b.done ?? {})])) {
    const src = doneTime(n, k) >= doneTime(o, k) ? n : o;
    out.done[k] = !!src.done?.[k];
    out.doneAt[k] = doneTime(src, k);
  }
  return out;
}

export function mergeState(a, b) {
  const out = structuredClone(EMPTY);
  for (const s of [a, b]) for (const [dev, days] of Object.entries(s.days)) {
    const d = (out.days[dev] ??= {});
    for (const [day, sec] of Object.entries(days)) d[day] = Math.max(d[day] ?? 0, sec);
  }
  for (const [k, key] of Object.entries(LIST_KEYS)) out[k] = mergeList(a[k], b[k], key, CAPS[k]);
  for (const s of [a, b]) for (const [id, t] of Object.entries(s.deleted)) out.deleted[id] = Math.max(out.deleted[id] ?? 0, t);
  const ids = [...new Set([...Object.keys(a.lessons), ...Object.keys(b.lessons)])].filter((id) => !(id in out.deleted));
  const all = ids.map((id) => (a.lessons[id] && b.lessons[id] ? mergeLesson(a.lessons[id], b.lessons[id]) : a.lessons[id] ?? b.lessons[id]))
    .sort((x, y) => y.at - x.at || (x.id < y.id ? -1 : 1));
  let made = 0;
  for (const l of all) if (l.id.startsWith('r-') || ++made <= 60) out.lessons[l.id] = l;
  return out;
}

export const sumDays = (days) => {
  const out = {};
  for (const d of Object.values(days)) for (const [k, v] of Object.entries(d)) out[k] = (out[k] ?? 0) + v;
  return out;
};

export class SyncError extends Error {}

const encode = (text) => {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0)));

const checked = new Set(); // gizli olduğu doğrulanan depolar

// read(): bu cihazın durumu. write(state): birleşmiş durumu bu cihaza yazar.
export async function syncOnce({ repo, token, file, read, write }) {
  const path = `/contents/${encodeURIComponent(file)}`;
  if (!/^[\w-]+\/(?!\.\.?$)[\w.-]+$/.test(repo)) throw new SyncError('Depo adı “kullanıcı/depo” biçiminde olmalı.');
  const api = async (at, opt = {}) => {
    const res = await fetch(`https://api.github.com/repos/${repo}${at}`, {
      cache: 'no-store', ...opt,
      headers: { Accept: 'application/vnd.github+json', ...opt.headers, Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' },
    });
    if (res.status === 401) throw new SyncError('Eşitleme anahtarı geçersiz veya süresi dolmuş.');
    return res;
  };
  if (!checked.has(repo + token)) {
    const res = await api('');
    if (!res.ok) throw new SyncError('Depo bulunamadı ya da anahtarın bu depoya izni yok.');
    if (!(await res.json()).private) throw new SyncError('Bu depo herkese açık. Verilerin için gizli bir depo kullan.');
    checked.add(repo + token);
  }
  for (let i = 0; i < 4; i++) {
    const res = await api(path);
    let remote = null, sha;
    if (res.ok) {
      const f = await res.json();
      sha = f.sha;
      const text = f.content ? decode(f.content) : await (await api(path, { headers: { Accept: 'application/vnd.github.raw+json' } })).text();
      remote = JSON.parse(text);
      if (remote.v !== 1) throw new SyncError('Bu cihazdaki uygulama eski. Kapatıp yeniden aç.');
    } else if (res.status !== 404) throw new SyncError(`GitHub yanıt vermedi (${res.status}).`);
    const merged = mergeState(read(), remote ?? EMPTY);
    if (!remote || canonical(merged) !== canonical(remote)) {
      const put = await api(path, { method: 'PUT', body: JSON.stringify({ message: 'Talk2Me sync', content: encode(canonical(merged)), sha }) });
      if (put.status === 409 || put.status === 422) continue; // öbür cihaz araya girdi: yeniden oku
      if (!put.ok) throw new SyncError('Yazma izni yok. Anahtarda “Contents: Read and write” seçili olmalı.');
    }
    write(mergeState(read(), merged)); // beklerken bu cihazda değişenler de korunur
    return;
  }
  throw new SyncError('Eşitleme çakıştı, birazdan yeniden denenecek.');
}
