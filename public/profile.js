// Bu cihazdaki profiller. Her kişinin anahtarı, seviyesi, okudukları ve sohbetleri ayrı kayıt adlarıyla durur.
// Modül, biri profilini açana kadar bekler (top-level await); app.js ancak ondan sonra çalışır.
import { $, el, icon } from './dom.js';
import { LEVELS, levelOf } from './logic.js';
import { syncFile } from './sync.js';

const LIST = 't2m.people', WHO = 't2m.who', ASK = '?';
const load = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const people = () => load(LIST) ?? [];
export const prefix = (p) => (p.id ? `t2m.${p.id}.` : 't2m.'); // ilk profil, profillerden önceki kayıt adlarını kullanır
const keysOf = (p) => Object.keys(localStorage).filter((k) => k.startsWith(prefix(p)) && (p.id || (k !== LIST && !/^t2m\.[0-9a-f]{6}\./.test(k))));

const cleanName = (s) => s.replace(/\s+/g, ' ').trim().slice(0, 20);
const same = (a, b) => syncFile(a) === syncFile(b); // eşitleme dosyaları da ayrı kalsın
export const nameProblem = (name, id) => (!cleanName(name) ? 'Bir ad yaz.' : people().some((p) => p.id !== id && same(p.name, cleanName(name))) ? 'Bu ad başka bir profilde var.' : '');
export const pinProblem = (pin) => (pin && !/^\d{4,8}$/.test(pin) ? 'Şifre 4–8 rakam olmalı.' : '');

// Şifrenin kendisi değil, tuzlanmış özeti saklanır. Basit bir kilittir; kayıtları şifrelemez.
async function digest(pin, salt) {
  const raw = (s) => new TextEncoder().encode(s);
  const key = await crypto.subtle.importKey('raw', raw(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: raw(salt), iterations: 200000 }, key, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits)));
}
const lockFor = async (pin) => { const salt = crypto.randomUUID(); return { salt, hash: await digest(pin, salt) }; };

// change: { name, pin }. pin: '' kilidi kaldırır, undefined dokunmaz.
export async function updatePerson(p, { name, pin }) {
  const lock = pin === undefined ? p.lock : pin ? await lockFor(pin) : undefined;
  Object.assign(p, { name: cleanName(name ?? p.name), lock });
  save(LIST, people().map((x) => (x.id === p.id ? p : x)));
}
export function removePerson(p) {
  keysOf(p).forEach((k) => localStorage.removeItem(k));
  save(LIST, people().filter((x) => x.id !== p.id));
  sessionStorage.removeItem(WHO);
  location.reload();
}
// Sayfa yeniden açılır; böylece önceki kişiden bellekte bir şey kalmaz.
export function switchPerson() {
  sessionStorage.setItem(WHO, ASK);
  location.reload();
}

export function avatar(p) {
  const a = el('span', `avatar tone${Math.max(0, people().findIndex((x) => x.id === p.id)) % 4}`, [...p.name][0].toLocaleUpperCase('tr'));
  a.setAttribute('aria-hidden', 'true');
  return a;
}

const panes = ['pick', 'pinForm', 'personForm'];
const pane = (id) => panes.forEach((x) => { $(x).hidden = x !== id; });

// Seçim ekranı. Kişi belli olunca onu döndürür.
function choose() {
  return new Promise((done) => {
    $('who').hidden = false;
    const showList = () => {
      const list = people();
      if (!list.length) return showForm();
      $('people').replaceChildren(...list.map((p) => {
        const b = el('button', 'person'), t = el('span');
        t.append(el('strong', '', p.name), el('small', '', LEVELS[levelOf(load(`${prefix(p)}settings`)?.me)]?.name ?? ''));
        b.append(avatar(p), t);
        if (p.lock) b.append(icon('lock'));
        b.onclick = () => (p.lock ? showPin(p) : done(p));
        return b;
      }));
      const add = el('button', 'person add');
      add.append(icon('plus'), el('strong', '', 'Profil ekle'));
      add.onclick = showForm;
      $('people').append(add);
      pane('pick');
    };

    const showPin = (p) => {
      $('pinTitle').textContent = `Merhaba ${p.name}`;
      $('pin').value = $('pinError').textContent = '';
      $('pinForm').onsubmit = async (e) => {
        e.preventDefault();
        const v = $('pin').value.trim(), key = load(`${prefix(p)}settings`)?.key;
        if (key && v === key) await updatePerson(p, { pin: '' }); // şifresini unutan, anahtarıyla açar
        else if (await digest(v, p.lock.salt) !== p.lock.hash) {
          $('pinError').textContent = `Şifre yanlış.${key ? ' Unuttuysan buraya bu profilin Gemini anahtarını yapıştır; şifre kalkar.' : ''}`;
          return $('pin').select();
        }
        done(p);
      };
      pane('pinForm');
      $('pin').focus();
    };

    const showForm = () => {
      const first = !people().length, old = first && keysOf({ id: '' }).some((k) => /\.(?:settings|days|lessons|current)$/.test(k));
      const known = old ? load('t2m.settings') ?? {} : {};
      let level = old ? 'B2' : ''; // profillerden önce sohbet B2'ye göreydi
      $('personTitle').textContent = old ? 'Bu cihazdaki kayıtlar kimin?' : first ? 'Talk2Me’ye hoş geldin' : 'Yeni profil';
      $('personIntro').textContent = old ? 'Artık herkesin ayrı profili var. Önce bu kayıtların sahibini gir; başka biri için sonra yeni profil ekleyebilirsin.'
        : 'Anahtar, seviye, okunan metinler ve sohbetler yalnızca bu profilde görünür.';
      $('personName').value = $('personPin').value = $('personError').textContent = '';
      $('personBack').hidden = first;
      $('personLevel').replaceChildren(...Object.entries(LEVELS).map(([id, v]) => {
        const l = el('label'), i = el('input'), t = el('span');
        i.type = 'radio'; i.name = 'personLevel'; i.value = id; i.checked = id === level;
        i.onchange = () => { level = id; };
        t.append(el('b', '', v.name), el('span', '', v.tag), el('small', '', v.can));
        l.append(i, t);
        return l;
      }));
      $('personForm').onsubmit = async (e) => {
        e.preventDefault();
        const id = first ? '' : crypto.randomUUID().slice(0, 6), pin = $('personPin').value.trim();
        const problem = nameProblem($('personName').value, id) || (level ? '' : 'Seviyeni seç.') || pinProblem(pin);
        $('personError').textContent = problem;
        if (problem) return;
        const p = { id, name: cleanName($('personName').value) };
        if (pin) p.lock = await lockFor(pin);
        save(`${prefix(p)}settings`, { ...(level === 'A2' && { rate: 0.85 }), ...known, me: level, level });
        save(LIST, [...people(), p]);
        done(p);
      };
      pane('personForm');
      $('personName').focus();
    };

    $('pinBack').onclick = $('personBack').onclick = showList;
    showList();
  });
}

async function open() {
  const list = people(), who = sessionStorage.getItem(WHO);
  // Aynı sekmede yenilenen sayfa yeniden sormaz; tek ve şifresiz profil doğrudan açılır.
  const p = list.find((x) => x.id === who) ?? (list.length === 1 && !list[0].lock && who !== ASK ? list[0] : await choose());
  sessionStorage.setItem(WHO, p.id);
  $('who').hidden = true;
  return p;
}
export const me = await open();
