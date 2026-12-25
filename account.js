// Hesaplar: Google ile giriş, davetle üyelik ve bu cihazdaki eski profillerin hesaba taşınması.
// Modül, biri giriş yapana kadar bekler (top-level await); app.js ancak ondan sonra çalışır.
import { $, el } from './dom.js';
import { LEVELS, levelOf } from './logic.js';
import * as cloud from './cloud.js';

const HERE = 't2m.session', TRIP = 't2m.trip', OLD = 't2m.people'; // TRIP: Google'a gidip dönerken bekleyen davet kodu ve giriş sayıları
const load = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
export const prefix = (p) => `t2m.u-${p.id}.`; // her hesabın kayıtları bu cihazda da ayrı adlarla durur

export function avatar(name) {
  const a = el('span', `avatar tone${[...name].reduce((n, c) => n + c.codePointAt(0), 0) % 4}`, [...name][0].toLocaleUpperCase('tr'));
  a.setAttribute('aria-hidden', 'true');
  return a;
}

// Hesabın bu cihazdaki ayarlarına ekler.
const note = (p, x) => save(`${prefix(p)}settings`, { ...load(`${prefix(p)}settings`), ...x });
// Kayıtlar bu cihazda kalır, aynı hesapla girince yeniden görünür. Ortak anahtar silinir.
function leave(p) {
  note(p, { key: '' });
  localStorage.removeItem(HERE);
}
export function signOut() {
  leave(me);
  location.reload(); // önceki kişiden bellekte bir şey kalmasın
}

/* ---------- Giriş ve üyelik ---------- */

function toGoogle(code) {
  const trip = { code, state: crypto.randomUUID(), nonce: crypto.randomUUID() };
  save(TRIP, trip);
  location.assign(cloud.googleUrl(new URL('.', location.href).href, trip.state, trip.nonce));
}
async function person(a, owner) {
  const p = { ...a, owner }, key = await cloud.sharedKey();
  if (key) note(p, { key });
  return p;
}
// Kurulum bağlantısını açan üye henüz yönetici değilse yeniden kaydolur.
const joined = (m, code) => m && (m.owner || !code.startsWith(cloud.SETUP));

// jwt: Google'dan dönüldüyse kimlik. Üye olan doğrudan girer, yeni gelen seviyesini seçip davetiyle üye olur.
function enter(code, jwt, nonce, error) {
  return new Promise((done) => {
    let who = null, level = ''; // who: Google ile girmiş, henüz üye olmamış kişi
    const paint = (busy, error = '') => {
      $('enterTitle').textContent = who ? `Hoş geldin, ${who.name}` : 'Spokenova’ya hoş geldin';
      $('enterIntro').textContent = !who ? 'Google hesabınla gir; kayıtların telefonda da bilgisayarda da seninle gelsin. Uygulamada senden başkası göremez.'
        : code ? `${who.mail} ile giriş yaptın. Başlamak için seviyeni seç.` : `${who.mail} henüz üye değil. Davet kodunu yaz ya da başka bir hesap seç.`;
      $('newOnly').hidden = $('enterGo').hidden = $('enterSwap').hidden = !who;
      $('google').hidden = !!who;
      $('codeRow').hidden = !!code;
      $('google').disabled = $('enterGo').disabled = busy;
      $('googleText').textContent = busy ? 'Bir saniye…' : 'Google ile devam et';
      $('enterGo').textContent = busy ? 'Bir saniye…' : 'Başla';
      $('enterError').textContent = error;
    };
    const run = async (job) => {
      paint(true);
      try { await job(); paint(false); } catch (e) { paint(false, e instanceof cloud.CloudError ? e.message : 'Bağlantı kurulamadı. İnternetini kontrol et.'); }
    };
    const arrive = async () => {
      const a = await cloud.signIn(jwt, nonce), m = await cloud.membership();
      if (joined(m, code)) done(await person(a, m.owner)); else who = a;
    };
    const create = async (c) => {
      let m = await cloud.membership(); // yarıda kesilen ilk deneme üye yapmış olabilir
      if (!joined(m, c)) {
        if (!c.startsWith(cloud.SETUP) && !(await cloud.inviteOk(c))) { code = ''; throw new cloud.CloudError('INVITE'); }
        await cloud.join(c);
        m = { owner: c.startsWith(cloud.SETUP) };
      }
      const p = await person(who, m.owner);
      note(p, { handsfree: true, ...(level === 'A2' && { rate: 0.85 }), me: level, level, at: Date.now() });
      done(p);
    };
    $('levelPick').replaceChildren(...Object.entries(LEVELS).map(([id, v]) => {
      const l = el('label'), i = el('input'), t = el('span');
      i.type = 'radio'; i.name = 'levelPick'; i.value = id;
      i.onchange = () => { level = id; };
      t.append(el('b', '', v.name), el('span', '', v.tag), el('small', '', v.can));
      l.append(i, t);
      return l;
    }));
    $('google').onclick = $('enterSwap').onclick = () => { paint(true); toGoogle(code); };
    window.addEventListener('pageshow', (e) => { if (e.persisted) paint(false); }); // Google'dan geri tuşuyla dönüldü
    $('enter').onsubmit = (e) => {
      e.preventDefault();
      const c = code || $('code').value.split('=').pop().trim(); // bağlantının tamamı da yapıştırılabilir
      if (!level || !c) paint(false, level ? 'Davet kodunu yaz. Kodu seni davet eden kişi verir.' : 'Seviyeni seç.');
      else run(() => create(c));
    };
    $('enter').hidden = false;
    if (jwt) { run(arrive); return; }
    paint(false, error);
    if (code && !code.startsWith(cloud.SETUP)) cloud.inviteOk(code).then((ok) => {
      if (ok) return;
      save(TRIP, {});
      code = '';
      paint(false, 'Bu davet kullanılmış ya da süresi dolmuş. Daha önce katıldıysan yine girebilirsin, katılmadıysan yeni bir davet iste.');
    }, () => {});
  });
}

/* ---------- Hesaplardan önceki kayıtlar ---------- */

// İlk eski profil t2m.<ad>, sonrakiler t2m.<6 hane>.<ad> adlarını kullanırdı.
const oldPrefix = (p) => (p.id ? `t2m.${p.id}.` : 't2m.');
const oldKeys = (p) => Object.keys(localStorage).filter((k) => (p.id ? k.startsWith(oldPrefix(p)) : /^t2m\.[^.]+$/.test(k) && ![HERE, TRIP, OLD].includes(k)));
const oldPeople = () => load(OLD) ?? (oldKeys({}).some((k) => /\.(?:settings|days|lessons|current)$/.test(k)) ? [{ id: '', name: 'Adsız kayıtlar' }] : []);
async function opens(p, pin) {
  if (!p.lock) return true;
  if (!pin) return false;
  if (pin === load(`${oldPrefix(p)}settings`)?.key) return true;
  const raw = (s) => new TextEncoder().encode(s), key = await crypto.subtle.importKey('raw', raw(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: raw(p.lock.salt), iterations: 200000 }, key, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits))) === p.lock.hash;
}

function adopt(old, p) {
  const at = `${prefix(p)}settings`, mine = load(at);
  for (const k of oldKeys(old)) {
    const v = localStorage.getItem(k), to = prefix(p) + k.slice(oldPrefix(old).length);
    localStorage.removeItem(k); // önce yer açılsın
    try { localStorage.setItem(to, v); } catch (e) { localStorage.setItem(k, v); throw e; }
  }
  // Eski anahtar yalnızca yöneticiye önerilir; üyeler ortak anahtarı kullanır.
  const { key, syncRepo, syncToken, ...rest } = load(at) ?? {};
  save(at, { ...rest, ...(p.owner && key && { oldKey: key }), ...mine });
  const left = oldPeople().filter((x) => x.id !== old.id);
  if (left.length) save(OLD, left); else localStorage.removeItem(OLD);
}

function bring(p, list) {
  return new Promise((done) => {
    const wrong = el('p', 'warn');
    wrong.setAttribute('role', 'alert');
    const row = (face, title, sub, go) => {
      const b = el('button', 'person'), t = el('span');
      t.append(el('strong', '', title), ...(sub ? [el('small', '', sub)] : []));
      b.append(...(face ? [face] : []), t);
      b.onclick = go;
      return b;
    };
    $('oldList').replaceChildren(...list.map((old) => row(avatar(old.name), old.name, LEVELS[levelOf(load(`${oldPrefix(old)}settings`)?.me)]?.name, async () => {
      if (old.lock && !(await opens(old, prompt(`“${old.name}” profilinin şifresi`) ?? ''))) { wrong.textContent = 'Şifre yanlış.'; return; }
      adopt(old, p);
      done();
    })), row(null, 'Bunlar benim değil', '', done), wrong);
    $('enter').hidden = true;
    $('old').hidden = false;
  });
}

async function open() {
  const sent = new URLSearchParams(location.hash.slice(1)), trip = load(TRIP) ?? {};
  const invited = sent.get('davet')?.match(/^[\w-]+$/)?.[0], back = sent.has('id_token') || sent.has('error');
  if (invited || back) history.replaceState(null, '', location.pathname + location.search); // kod ve kimlik adreste kalmasın
  let p = load(HERE);
  if (p && invited && confirm(`Bu bağlantı yeni bir hesap açmak için. Şu an “${p.name}” olarak giriş yapılı. Çıkış yapılsın mı?`)) {
    leave(p);
    p = null;
  }
  $('who').hidden = !!p;
  if (!p) {
    const code = invited ?? trip.code ?? '', ours = back && sent.get('state') === trip.state; // başka yerden gelen kimlik kabul edilmez
    save(TRIP, { code }); // giriş sayıları tek kullanımlıktır; davet, sayfa yenilense de kalır
    save(HERE, p = await enter(code, ours && sent.get('id_token'), trip.nonce, back ? new cloud.CloudError('GOOGLE').message : ''));
  }
  localStorage.removeItem(TRIP);
  cloud.resume(p, (refresh) => { if (load(HERE)?.id === p.id) save(HERE, { ...load(HERE), refresh }); });
  const old = oldPeople();
  // device kaydı yoksa bu hesap bu cihazda ilk kez açılıyordur.
  if (old.length && !localStorage.getItem(`${prefix(p)}device`)) { $('who').hidden = false; await bring(p, old); }
  $('who').hidden = true;
  return p;
}
// Giriş beklenmeden kurulur ki güncellemede eski ve yeni dosyalar karışmasın. Desteklenmezse uygulama çevrimiçi çalışır.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
window.addEventListener('hashchange', () => { if (location.hash.startsWith('#davet=')) location.reload(); });
export const me = await open();
