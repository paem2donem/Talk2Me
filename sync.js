// Cihazlar arası eşitleme: iki durumun kayıpsız birleştirilmesi. İki cihaz aynı anda değiştirse de sonuç aynıdır.
// Kayıtların durduğu yer cloud.js içindedir.

export const EMPTY = { v: 1, days: {}, mistakes: [], words: [], titles: [], deleted: {}, lessons: {}, prefs: { at: 0 } };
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
  out.prefs = b.prefs.at > a.prefs.at || (b.prefs.at === a.prefs.at && canonical(b.prefs) > canonical(a.prefs)) ? b.prefs : a.prefs;
  return out;
}

export const sumDays = (days) => {
  const out = {};
  for (const d of Object.values(days)) for (const [k, v] of Object.entries(d)) out[k] = (out[k] ?? 0) + v;
  return out;
};

export class SyncError extends Error {}

// load(): buluttaki { state, tag } ya da null. save(state, tag): araya öbür cihaz girdiyse false.
// read(): bu cihazın durumu. write(state): birleşmiş durumu bu cihaza yazar.
export async function syncOnce({ load, save, read, write }) {
  for (let i = 0; i < 4; i++) {
    const remote = await load();
    if (remote && remote.state.v !== 1) throw new SyncError('Bu cihazdaki uygulama eski. Kapatıp yeniden aç.');
    const merged = mergeState(read(), remote?.state ?? EMPTY);
    if ((!remote || canonical(merged) !== canonical(remote.state)) && !(await save(merged, remote?.tag))) continue;
    write(mergeState(read(), merged)); // beklerken bu cihazda değişenler de korunur
    return;
  }
  throw new SyncError('Eşitleme çakıştı, birazdan yeniden denenecek.');
}
