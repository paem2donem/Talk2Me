// Hesaplar: giriş, davetle hesap açma ve bu cihazdaki eski profillerin hesaba taşınması.
// Modül, biri giriş yapana kadar bekler (top-level await); app.js ancak ondan sonra çalışır.
import { $, el } from './dom.js';
import { LEVELS, levelOf } from './logic.js';
import * as cloud from './cloud.js';

const HERE = 't2m.session', LAST = 't2m.last', OLD = 't2m.people';
const load = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
export const prefix = (p) => `t2m.u-${p.slug}.`; // her hesabın kayıtları bu cihazda da ayrı adlarla durur

export function avatar(name) {
  const a = el('span', `avatar tone${[...cloud.slug(name)].reduce((n, c) => n + c.charCodeAt(0), 0) % 4}`, [...name][0].toLocaleUpperCase('tr'));
  a.setAttribute('aria-hidden', 'true');
  return a;
}

// Hesabın bu cihazdaki ayarlarına ekler.
const note = (p, x) => save(`${prefix(p)}settings`, { ...load(`${prefix(p)}settings`), ...x });
// Kayıtlar bu cihazda kalır, aynı hesapla girince yeniden görünür. Ortak anahtar silinir.
function leave(p) {
  note(p, { key: '' });
  save(LAST, p.name);
  localStorage.removeItem(HERE);
}
export function signOut() {
  leave(me);
  location.reload(); // önceki kişiden bellekte bir şey kalmasın
}
export const newPassword = (old, password) => cloud.changePassword(me.slug, old, password);

/* ---------- Giriş ve hesap açma ---------- */

async function person(name, shown, a) {
  const [owner, key] = await Promise.all([cloud.isOwner(), cloud.sharedKey()]);
  const p = { slug: cloud.slug(name), name: shown, ...a, owner };
  if (key) note(p, { key });
  return p;
}
async function logIn(name, password) {
  const a = await cloud.signIn(name, password), shown = await cloud.membership(name);
  if (!shown) throw new cloud.CloudError('NOT_MEMBER');
  return person(name, shown, a);
}
async function create(name, password, code, level) {
  if (!code.startsWith(cloud.SETUP) && !(await cloud.inviteOk(code))) throw new cloud.CloudError('INVITE');
  let a;
  try { a = await cloud.signUp(name, password); } catch (e) {
    if (e.code !== 'EMAIL_EXISTS') throw e;
    // Kendi hesabı olabilir: yarım kalmış kayıt ya da bağlantıyı yeniden açan üye.
    a = await cloud.signIn(name, password).catch((x) => { throw x.code === 'INVALID_LOGIN_CREDENTIALS' ? e : x; });
  }
  let shown = await cloud.membership(name);
  if (!shown) await cloud.join(shown = name, code);
  const p = await person(name, shown, a);
  note(p, { ...(level === 'A2' && { rate: 0.85 }), me: level, level, at: Date.now() });
  return p;
}

// invited: davet bağlantısındaki kod.
function enter(invited) {
  return new Promise((done) => {
    let fresh = !!invited, level = '';
    const paint = () => {
      $('enterTitle').textContent = invited ? 'Talk2Me’ye hoş geldin' : fresh ? 'Hesap aç' : 'Giriş yap';
      $('enterIntro').textContent = fresh ? 'Bir kullanıcı adı ve şifre seç. Aynı bilgilerle telefonda da bilgisayarda da kayıtların açılır.' : 'Kayıtların hesabınla gelir, uygulamada senden başkası göremez.';
      $('enterGo').textContent = fresh ? 'Hesap aç' : 'Giriş yap';
      $('enterSwap').textContent = fresh ? 'Hesabım var, giriş yap' : 'Hesabın yok mu? Hesap aç';
      $('newOnly').hidden = !fresh;
      $('codeRow').hidden = !!invited;
      $('userPass').autocomplete = fresh ? 'new-password' : 'current-password';
      $('enterError').textContent = '';
    };
    $('userName').value = load(LAST) ?? '';
    $('levelPick').replaceChildren(...Object.entries(LEVELS).map(([id, v]) => {
      const l = el('label'), i = el('input'), t = el('span');
      i.type = 'radio'; i.name = 'levelPick'; i.value = id;
      i.onchange = () => { level = id; };
      t.append(el('b', '', v.name), el('span', '', v.tag), el('small', '', v.can));
      l.append(i, t);
      return l;
    }));
    $('showPass').onchange = (e) => { $('userPass').type = e.target.checked ? 'text' : 'password'; };
    $('enterSwap').onclick = () => { fresh = !fresh; paint(); };
    $('enter').onsubmit = async (e) => {
      e.preventDefault();
      const name = $('userName').value.replace(/\s+/g, ' ').trim(), password = $('userPass').value;
      const code = invited ?? $('code').value.split('=').pop().trim(); // bağlantının tamamı da yapıştırılabilir
      const problem = cloud.slug(name).length < 3 ? 'Kullanıcı adında en az 3 harf ya da rakam olsun.' : password.length < 6 ? 'Şifre en az 6 karakter olsun.'
        : fresh && !level ? 'Seviyeni seç.' : fresh && !code ? 'Davet kodunu yaz. Kodu seni davet eden kişi verir.' : '';
      $('enterError').textContent = problem;
      if (problem) return;
      $('enterGo').disabled = true;
      $('enterGo').textContent = 'Bir saniye…';
      try { done(fresh ? await create(name, password, code, level) : await logIn(name, password)); } catch (err) {
        if (err.code === 'NOT_MEMBER') { fresh = true; invited = undefined; }
        paint();
        $('enterError').textContent = err instanceof cloud.CloudError ? err.message : 'Bağlantı kurulamadı. İnternetini kontrol et.';
      } finally { $('enterGo').disabled = false; }
    };
    paint();
    $('enter').hidden = false;
    $('userName').focus();
  });
}

/* ---------- Hesaplardan önceki kayıtlar ---------- */

// İlk eski profil t2m.<ad>, sonrakiler t2m.<6 hane>.<ad> adlarını kullanırdı.
const oldPrefix = (p) => (p.id ? `t2m.${p.id}.` : 't2m.');
const oldKeys = (p) => Object.keys(localStorage).filter((k) => (p.id ? k.startsWith(oldPrefix(p)) : /^t2m\.[^.]+$/.test(k) && ![HERE, LAST, OLD].includes(k)));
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
  const code = location.hash.match(/^#davet=([\w-]+)$/)?.[1];
  if (code) history.replaceState(null, '', location.pathname + location.search);
  let p = load(HERE);
  if (p && code && confirm(`Bu bağlantı yeni bir hesap açmak için. Şu an “${p.name}” olarak giriş yapılı. Çıkış yapılsın mı?`)) {
    leave(p);
    p = null;
  }
  $('who').hidden = !!p;
  if (!p) save(HERE, p = await enter(code));
  cloud.resume(p, (refresh) => { if (load(HERE)?.slug === p.slug) save(HERE, { ...load(HERE), refresh }); });
  const old = oldPeople();
  // device kaydı yoksa bu hesap bu cihazda ilk kez açılıyordur.
  if (old.length && !localStorage.getItem(`${prefix(p)}device`)) { $('who').hidden = false; await bring(p, old); }
  $('who').hidden = true;
  return p;
}
window.addEventListener('hashchange', () => { if (location.hash.startsWith('#davet=')) location.reload(); });
export const me = await open();
