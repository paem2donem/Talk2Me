import {
  FAST_MODELS, SMART_MODELS, LESSON_MODELS, MODES, SECTIONS, STEPS, systemPrompt, reportPrompt, HINT_PROMPT, TURN_SCHEMA, HINT_SCHEMA, REPORT_SCHEMA,
  LESSON_SCHEMA, READ_SCHEMA, lessonPrompt, readPrompt, markWords, splitParagraphs,
  PICTURE_SCHEMA, PICTURE_PROMPT, doneCount, isComplete, upsertLesson, CATEGORIES, LEVELS,
  partialString, readyLength, sseParser, splitSentences, encodeWav, dayKey, streak,
} from './logic.js';
import { EMPTY, LIST_KEYS, canonical, mergeState, sumDays, syncOnce, SyncError } from './sync.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('t2m.' + k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem('t2m.' + k, JSON.stringify(v)); if (k in EMPTY && k !== 'v') queueSync(); },
  del(k) { localStorage.removeItem('t2m.' + k); },
};

const settings = { key: '', voice: '', rate: 1, handsfree: false, explain: 'tr', speed: 'fast', showText: true, cat: '', level: 7, syncRepo: '', syncToken: '', ...store.get('settings', {}) };
let syncTimer = 0, syncing = false, again = false, applying = false; // eşitleme durumu

// Eski kayıt biçimlerini eşitlenebilir hâle getirir.
let device = store.get('device', '');
if (!device) store.set('device', device = crypto.randomUUID().slice(0, 8));
{
  const days = store.get('days', {});
  if (Object.values(days).some((v) => typeof v === 'number')) store.set('days', { [device]: days });
  for (const [k, key] of Object.entries(LIST_KEYS)) {
    const list = store.get(k, []);
    if (list.some((x) => typeof x === 'string')) store.set(k, list.map((x) => (typeof x === 'string' ? { [key]: x, at: 0 } : x)));
  }
}

let session = null;      // { mode, topic, messages: [{role, text, card, corrections, better}], seconds }
let lesson = null;       // açık okuma dersi
let state = 'idle';      // idle | recording | thinking | speaking
let abort = null;        // süren istek
let turn = null;         // süren konuşma turu (düzeltmeler ses başladıktan sonra gelir)
let retry = null;        // başarısız isteği yeniden deneme

/* ---------- Gemini ---------- */

class ApiError extends Error {}

const busyUntil = {}; // kotası dolan modeli bir dakika atla, her turda yeniden bekletmesin

async function gemini({ system, contents, schema, signal, onText, models = SMART_MODELS }) {
  let last;
  const free = models.filter((m) => !(busyUntil[m.id] > Date.now()));
  for (const { id: model, thinking: level } of free.length ? free : models) {
    for (const thinking of [true, false]) {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': settings.key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents,
          generationConfig: {
            responseMimeType: 'application/json', responseSchema: schema,
            ...(thinking && { thinkingConfig: { thinkingLevel: level } }),
          },
        }),
      });
      if (res.ok) {
        const parse = sseParser(), reader = res.body.getReader(), dec = new TextDecoder();
        let full = '';
        for (;;) {
          const { done, value } = await reader.read();
          full += parse(done ? '\n' : dec.decode(value, { stream: true }));
          onText?.(full);
          if (done) break;
        }
        try { return JSON.parse(full); } catch { throw new ApiError('Yanıt yarım kaldı.'); }
      }
      const msg = (await res.json().catch(() => null))?.error?.message ?? '';
      last = { status: res.status, msg };
      if (res.status === 400 && thinking && /thinking/i.test(msg)) continue;
      break;
    }
    // Kota, yoğunluk veya kaldırılmış modelde sıradaki ücretsiz modele geç.
    if (![404, 429, 500, 503].includes(last.status)) break;
    busyUntil[model] = Date.now() + 60000;
  }
  if (last.status === 429) throw new ApiError('Ücretsiz kullanım sınırı doldu. Biraz bekle; günlük sınırsa yarın yenilenir.');
  if (/api key/i.test(last.msg) || [401, 403].includes(last.status)) throw new ApiError('API anahtarı kabul edilmedi. Ayarlar’dan kontrol et.');
  if (last.status >= 500) throw new ApiError('Google şu an yoğun. Birazdan tekrar dene.');
  throw new ApiError(`İstek başarısız (${last.status}). ${last.msg}`);
}

const errorText = (e) => e instanceof ApiError ? e.message
  : e instanceof TypeError ? 'Bağlantı kurulamadı. İnternetini kontrol et.' : `Bir sorun oluştu: ${e.message}`;

/* ---------- Ses çıkışı ---------- */

const synth = window.speechSynthesis;
let speakId = 0;

function voices() {
  const score = (v) => (/natural/i.test(v.name) ? 4 : 0) + (/google|premium|enhanced|siri/i.test(v.name) ? 2 : 0) + (/ava|andrew|aria|jenny|samantha/i.test(v.name) ? 1 : 0);
  return (synth?.getVoices() ?? []).filter((v) => /^en[-_]US/i.test(v.lang)).sort((a, b) => score(b) - score(a));
}

// Parça parça gelen metni sırayla okur. done: sonuna kadar okunduysa true, kesildiyse false.
function speaker(opts = {}) {
  const id = ++speakId;
  synth?.cancel();
  const list = voices();
  const voice = list.find((v) => v.voiceURI === (opts.voice ?? settings.voice)) ?? list[0];
  let queue = Promise.resolve(), finish;
  const done = new Promise((r) => { finish = r; });
  const say = (part) => id !== speakId ? null : new Promise((next) => {
    const u = new SpeechSynthesisUtterance(part);
    u.lang = 'en-US'; u.rate = opts.rate ?? settings.rate;
    if (voice) u.voice = voice;
    const timer = setTimeout(next, 5000 + part.length * 150); // onend hiç gelmezse kilitlenme
    u.onend = u.onerror = () => { clearTimeout(timer); next(); };
    speaker.current = u; // Chrome'un nesneyi erken silmesini önler
    synth.speak(u);
  });
  return {
    done,
    push(text) { if (synth) for (const part of splitSentences(text)) queue = queue.then(() => say(part)); },
    end() { queue.then(() => finish(id === speakId)); },
  };
}
function speak(text, opts) {
  const sp = speaker(opts);
  sp.push(text); sp.end();
  return sp.done;
}
const hush = () => { speakId++; synth?.cancel(); playing?.stopped?.(); };

async function afterSpeech(done) {
  setState('speaking');
  if (!await done || state !== 'speaking') return;
  setState('idle');
  if (settings.handsfree && session && !document.hidden) startRecording();
}
const sayReply = (text) => afterSpeech(speak(text));

/* ---------- Mikrofon ---------- */

const MAX_SECONDS = 300;
let rec = null;

// Kaydın nereye gideceği: durum gösterimi, ses seviyesi ve bitince yapılacak iş.
const chatTarget = {
  auto: () => settings.handsfree,
  alive: () => !!session,
  state: (s, note) => setState(s, note),
  tick(time) { $('status').textContent = `Dinliyorum ${time} · ${settings.handsfree ? 'susunca gönderilir' : 'bitince dokun'}`; },
  level: (v) => $('mic').style.setProperty('--level', v),
  onAudio: (part, seconds) => sendTurn(part, seconds),
};

function startRecording() {
  if (rec || state === 'thinking') return;
  $('hints').replaceChildren();
  record(chatTarget);
}

async function record(target) {
  if (rec) return;
  hush();
  const me = rec = { target, chunks: [], start: 0, spoke: false, discard: false };
  target.state('recording', 'Mikrofon açılıyor…');
  try {
    me.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    if (rec === me) rec = null;
    if (!me.discard) target.state('idle', e.name === 'NotAllowedError' ? 'Mikrofon izni verilmedi. Tarayıcı ayarından izin ver.' : 'Mikrofon bulunamadı.');
    return;
  }
  if (me.discard) { closeMic(me); return; }
  me.recorder = new MediaRecorder(me.stream);
  me.recorder.ondataavailable = (e) => e.data.size && me.chunks.push(e.data);
  me.recorder.onstop = () => finishRecording(me);
  me.ctx = new AudioContext();
  const analyser = me.ctx.createAnalyser();
  me.ctx.createMediaStreamSource(me.stream).connect(analyser);
  const data = new Float32Array(analyser.fftSize);
  me.start = Date.now();
  let lastLoud = me.start, noise = 0.01;
  me.recorder.start();
  me.timer = setInterval(() => {
    analyser.getFloatTimeDomainData(data);
    const rms = Math.sqrt(data.reduce((s, v) => s + v * v, 0) / data.length);
    noise = rms < noise ? rms * 0.5 + noise * 0.5 : noise * 0.995 + rms * 0.005;
    const now = Date.now(), sec = (now - me.start) / 1000;
    if (rms > Math.max(0.012, noise * 2.5)) { lastLoud = now; me.spoke = true; }
    target.level?.(Math.min(1, rms * 8));
    target.tick(`${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`);
    if (sec >= MAX_SECONDS) stopRecording();
    else if (target.auto?.()) {
      if (me.spoke && now - lastLoud > 1800) stopRecording();
      else if (!me.spoke && sec > 20) stopRecording(true);
    }
  }, 80);
}

function closeMic(r) {
  clearInterval(r.timer);
  r.stream?.getTracks().forEach((t) => t.stop());
  r.ctx?.close();
  r.target.level?.(0);
}

function stopRecording(discard = false) {
  const r = rec;
  if (!r) return;
  r.discard = discard;
  r.seconds = r.start ? (Date.now() - r.start) / 1000 : 0;
  rec = null;
  clearInterval(r.timer);
  if (r.recorder?.state === 'recording') r.recorder.stop();
  r.target.state('idle');
}

async function finishRecording(r) {
  closeMic(r);
  const t = r.target;
  if (r.discard || !t.alive()) return;
  if (r.seconds < 0.6) return t.state('idle', 'Çok kısa oldu, tekrar dener misin?');
  t.state('thinking');
  try {
    const wav = await toWav(new Blob(r.chunks, { type: r.recorder.mimeType }));
    if (t.alive()) t.onAudio({ inlineData: { mimeType: 'audio/wav', data: wav } }, r.seconds);
  } catch (e) {
    if (t.alive()) t.state('idle', `Ses kaydı işlenemedi: ${e.message}`);
  }
}

async function toWav(blob) {
  const ctx = new AudioContext();
  const audio = await ctx.decodeAudioData(await blob.arrayBuffer()).finally(() => ctx.close());
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * 16000)), 16000);
  const src = off.createBufferSource();
  src.buffer = audio; src.connect(off.destination); src.start();
  const bytes = encodeWav((await off.startRendering()).getChannelData(0), 16000);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/* ---------- Sohbet ---------- */

function addSeconds(seconds) {
  const all = store.get('days', {}), d = (all[device] ??= {});
  d[dayKey()] = (d[dayKey()] ?? 0) + seconds;
  store.set('days', all);
}

const OPENING = { role: 'user', parts: [{ text: '(The session starts now. Open the conversation in "reply". Leave transcript and corrections empty.)' }] };
const history = (s) => [OPENING, ...s.messages.slice(-40).map((m) => ({ role: m.role, parts: [{ text: m.text }] }))];

function setState(s, note) {
  state = s;
  const labels = { idle: 'Konuşmak için dokun', recording: 'Dinliyorum…', thinking: 'Düşünüyor…', speaking: 'Konuşuyor · araya girmek için dokun' };
  $('status').textContent = note ?? labels[s];
  $('mic').textContent = s === 'recording' ? '⏹️' : '🎙️';
  $('mic').setAttribute('aria-label', s === 'recording' ? 'Bitir ve gönder' : 'Konuş');
  $('mic').disabled = s === 'thinking';
  $('cancel').hidden = s !== 'recording';
  for (const id of ['hint', 'replay', 'finish', 'typeInput']) $(id).disabled = s === 'thinking' || s === 'recording';
}

// part: null ise sohbeti bot açar.
async function sendTurn(part, seconds = 0) {
  const s = session;
  setState('thinking');
  retry = null;
  $('hints').replaceChildren();
  await turn; // bot konuşurken araya girildiyse önceki turun kaydı tamamlansın
  if (session !== s) return;
  turn = runTurn(s, part, seconds);
}

async function runTurn(s, part, seconds) {
  const ctrl = abort = new AbortController();
  const user = part && { role: 'user', text: part.text ?? '…' };
  const bot = { role: 'model', text: '' };
  let userNode, botNode, sp = null, said = 0, reply = { text: '', done: false }, heard = part?.text ?? '';
  if (user) userNode = addMessage(user);
  const commit = () => {
    if (user && heard) {
      user.text = heard;
      s.messages.push(user);
      s.seconds += seconds;
      addSeconds(seconds);
    }
    if (heard || !part) { s.messages.push(bot); store.set('current', s); }
    if (user && !heard) userNode.remove(); else if (user) userNode = redraw(userNode, user);
    botNode = redraw(botNode, bot);
  };
  try {
    const recurring = store.get('mistakes', []).slice(0, 8).map((m) => `"${m.wrong}" → "${m.right}"`);
    const out = await gemini({
      system: systemPrompt({ ...s, explain: settings.explain, recurring }),
      contents: part ? [...history(s), { role: 'user', parts: [part] }] : history(s),
      schema: TURN_SCHEMA, signal: ctrl.signal,
      models: settings.speed === 'fast' ? FAST_MODELS : SMART_MODELS,
      onText(buf) { // ilk cümle hazır olunca konuş, dökümü ve düzeltmeleri bekleme
        if (session !== s) return;
        if (!reply.done) {
          reply = partialString(buf, 'reply');
          if (reply.text) {
            bot.text = reply.text;
            botNode = botNode ? redraw(botNode, bot) : addMessage(bot);
          }
          const ready = readyLength(reply);
          if (ready > said) {
            if (!sp) { sp = speaker(); afterSpeech(sp.done); }
            sp.push(reply.text.slice(said, ready));
            said = ready;
          }
          if (reply.done) sp?.end();
        }
        if (user && !heard) {
          const t = partialString(buf, 'transcript');
          if (t.done && t.text) { user.text = heard = t.text; userNode = redraw(userNode, user); }
        }
      },
    });
    if (session !== s) return;
    if (!reply.text) throw new ApiError('Boş yanıt geldi.');
    bot.card = out.card || '';
    if (user) {
      user.corrections = (out.corrections ?? []).filter((c) => c.wrong && c.right && c.wrong !== c.right);
      user.better = out.better || '';
    }
    commit();
  } catch (e) {
    if (ctrl.signal.aborted || session !== s) return;
    if (reply.done && reply.text && (heard || !part)) return commit(); // yalnızca düzeltmeler eksik kaldı
    if (sp) hush();
    userNode?.remove(); botNode?.remove();
    if (state === 'recording') return; // kullanıcı çoktan yeni söze başladı
    retry = () => sendTurn(part, seconds);
    setState('idle', errorText(e));
    const b = el('button', 'pill', 'Tekrar dene');
    b.onclick = () => retry?.();
    $('hints').replaceChildren(b);
  } finally {
    if (abort === ctrl) abort = null;
  }
}

function pair(c) {
  const d = el('div', 'pair');
  d.append(el('span', 'wrong', c.wrong), ' → ', el('span', 'right', c.right));
  if (c.type === 'pronunciation') d.append(' 🗣️');
  if (c.why) d.append(el('p', 'muted', c.why));
  return d;
}

function messageNode(m) {
  const w = el('div', `msg ${m.role}`);
  const b = el('div', 'bubble', m.text);
  b.lang = 'en';
  b.onclick = () => b.classList.toggle('peek');
  w.append(b);
  if (m.card) { const c = el('div', 'card cue', m.card); c.lang = 'en'; w.append(c); }
  const n = m.corrections?.length ?? 0;
  if (n || m.better) {
    const d = el('details', 'fix');
    d.open = settings.showText;
    d.append(el('summary', '', n ? `✏️ ${n} düzeltme` : '✨ Daha doğal hâli'));
    m.corrections?.forEach((c) => d.append(pair(c)));
    if (m.better) { const p = el('div', 'pair'); p.append('✨ ', el('span', 'right', m.better)); d.append(p); }
    w.append(d);
  } else if (m.corrections) w.append(el('div', 'fix muted', '✅ Hata yok'));
  return w;
}
const scrollLog = () => { $('log').scrollTop = $('log').scrollHeight; };
function addMessage(m) {
  const w = messageNode(m);
  $('log').append(w);
  scrollLog();
  return w;
}
function redraw(old, m) {
  const w = messageNode(m);
  if (old.querySelector('.peek')) w.querySelector('.bubble').classList.add('peek');
  old.replaceWith(w);
  scrollLog();
  return w;
}
function renderLog() { $('log').replaceChildren(); session?.messages.forEach(addMessage); }

function show(view, title = 'Talk2Me') {
  for (const v of ['home', 'chat', 'library', 'lesson', 'report']) $(v).hidden = v !== view;
  $('back').hidden = view === 'home';
  $('toggleText').hidden = view !== 'chat';
  $('title').textContent = title;
}

function stopAll() {
  abort?.abort();
  stopRecording(true);
  hush();
  session = null;
}
function leave() { stopAll(); lesson = null; renderHome(); }
// Dersin sohbeti veya özeti → ders → kitaplık → ana sayfa.
function goBack() {
  if (!$('lesson').hidden) { stopAll(); lesson = null; renderLibrary(); }
  else if (lesson) { const at = session?.section ?? lesson.last; stopAll(); renderLesson(at); }
  else leave();
}

function start(mode, topic, extra = {}) {
  $('topicDialog').close();
  if (!settings.key) return openSettings();
  synth?.speak(new SpeechSynthesisUtterance('')); // iOS: sesi dokunuşla aç
  session = { mode, topic, messages: [], seconds: 0, ...extra };
  store.del('current');
  openChat();
  sendTurn(null);
}
function openChat() {
  show('chat', `${MODES[session.mode].icon} ${session.topic}`);
  $('hints').replaceChildren();
  renderLog();
  setState('idle');
}

async function hint() {
  hush();
  const s = session;
  setState('thinking', 'Fikir arıyorum…');
  await turn;
  if (session !== s) return;
  const ctrl = abort = new AbortController();
  try {
    const out = await gemini({
      system: HINT_PROMPT, models: FAST_MODELS, schema: HINT_SCHEMA, signal: ctrl.signal,
      contents: [{ role: 'user', parts: [{ text: transcriptText(s) }] }],
    });
    if (session !== s) return;
    $('hints').replaceChildren(...out.hints.map((h) => {
      const c = el('div', 'card'); const en = el('div', '', h.en); en.lang = 'en';
      c.append(en, el('div', 'muted', h.tr)); return c;
    }));
    setState('idle', 'Birini seç, kendi cümlelerinle devam et');
  } catch (e) {
    if (!ctrl.signal.aborted && session === s) setState('idle', errorText(e));
  }
}

const transcriptText = (s) => s.messages.map((m) => `${m.role === 'user' ? 'USER' : 'PARTNER'}: ${m.text}`).join('\n');

/* ---------- Özet ---------- */

async function finish() {
  hush();
  const s = session;
  setState('thinking', 'Özet hazırlanıyor…');
  await turn;
  if (session !== s) return;
  if (!s.messages.some((m) => m.role === 'user')) { store.del('current'); return leave(); }
  const ctrl = abort = new AbortController();
  try {
    const r = await gemini({
      system: reportPrompt({ mode: s.mode, explain: settings.explain }), schema: REPORT_SCHEMA, signal: ctrl.signal,
      contents: [{ role: 'user', parts: [{ text: transcriptText(s) }] }],
    });
    if (session !== s) return;
    const old = store.get('mistakes', []);
    const seen = new Set(r.mistakes.map((m) => m.right.toLowerCase()));
    store.set('mistakes', [...r.mistakes.map((m) => ({ ...m, at: Date.now() })), ...old.filter((m) => !seen.has(m.right.toLowerCase()))].slice(0, 50));
    store.del('current');
    session = null;
    renderReport(r, s);
  } catch (e) {
    if (!ctrl.signal.aborted && session === s) setState('idle', errorText(e));
  }
}

function renderReport(r, s) {
  const root = $('report');
  root.replaceChildren();
  const section = (title, nodes) => { if (nodes.length) { const c = el('div', 'card'); c.append(...nodes); root.append(el('h2', '', title), c); } };
  const min = Math.max(1, Math.round(s.seconds / 60));
  root.append(el('p', 'muted', `${s.seconds ? `Yaklaşık ${min} dk konuştun · ` : ''}${s.messages.filter((m) => m.role === 'user').length} cevap`), el('p', '', r.summary));
  if (r.band) section('Tahmini IELTS bandı', [el('div', '', r.band)]);
  section('İyi yaptıkların', r.strengths.map((t) => el('div', '', `✅ ${t}`)));
  section('Üzerinde çalış', r.focus.map((t) => el('div', '', `🎯 ${t}`)));
  section('Düzeltmeler', r.mistakes.map(pair));
  section('İşine yarayacak kalıplar', r.phrases.map((p) => { const d = el('div', 'pair'); d.append(el('b', '', p.en), el('p', 'muted', p.tr)); return d; }));
  if (s.section && lesson) { lesson.last = s.section; setDone(lesson, s.section, true); }
  const b = el('button', 'primary', lesson ? 'Derse dön' : 'Yeni sohbet');
  b.onclick = goBack;
  root.append(b);
  show('report', 'Özet');
  root.scrollTop = 0;
}

/* ---------- Okuma dersi ---------- */

// Eski sürümde kaydedilen tek dersi kitaplığa taşır.
const legacy = store.get('lesson', null);
if (legacy) {
  store.set('lessons', upsertLesson(store.get('lessons', []), { id: `g-${Date.now()}`, topic: 'Okuma', at: Date.now(), ...legacy }));
  store.del('lesson');
}

const myLessons = () => store.get('lessons', []);
const saveLesson = (l) => { l.at = Date.now(); store.set('lessons', upsertLesson(myLessons(), l)); };
const pictureOf = (l) => (l.svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(l.svg)}` : `img/${l.id.startsWith('r-') ? l.id : 'book'}.svg`);
function picture(l, cls = '') {
  const i = el('img', cls);
  i.alt = '';
  i.onerror = () => { i.onerror = null; i.src = 'img/book.svg'; };
  i.src = pictureOf(l);
  return i;
}

let ready = null; // uygulamayla gelen hazır dersler
async function readyLessons() {
  if (!ready) {
    const res = await fetch('lessons.json');
    if (!res.ok) throw new Error('hazır dersler yüklenemedi');
    ready = (await res.json()).map((r) => ({
      ...r, reads: {}, done: {},
      vocabulary: r.vocabulary.map(([word, pos, ipa, definition, tr, example]) => ({ word, pos, ipa, definition, tr, example })),
    }));
  }
  return ready;
}

function openLesson(l) {
  l.level ??= ready?.find((r) => r.id === l.id)?.level;
  lesson = l;
  saveLesson(l);
  renderLesson();
}

for (const c of ['', ...CATEGORIES]) $('fCat').add(new Option(c || 'Hepsi', c));
$('fLevel').add(new Option('Hepsi', ''));
for (const [n, { cefr }] of Object.entries(LEVELS)) $('fLevel').add(new Option(`${n} · ${cefr}${n === '4' ? ' (en kolay)' : n === '10' ? ' (en zor)' : ''}`, n));
$('fCat').value = settings.cat;
$('fLevel').value = settings.level;
$('fCat').onchange = $('fLevel').onchange = () => {
  settings.cat = $('fCat').value;
  settings.level = $('fLevel').value && Number($('fLevel').value);
  store.set('settings', settings);
  renderLibrary();
};
const makeLevel = () => settings.level || 7;
$('makeLesson').onclick = () => { if (settings.key) newLesson(settings.cat || 'Sürpriz konu'); else openSettings(); };

async function renderLibrary() {
  show('library', '📖 Okuma dersleri');
  $('makeInfo').textContent = `Yeni ders: ${settings.cat || 'sürpriz konu'}, zorluk ${makeLevel()} (${LEVELS[makeLevel()].cefr}).`;
  let fresh = [], problem = '';
  try { fresh = await readyLessons(); } catch { problem = 'Hazır dersler yüklenemedi. İnternetini kontrol et.'; }
  if ($('library').hidden) return;
  const fits = (l) => (!settings.cat || l.topic === settings.cat) && (!settings.level || l.level === settings.level);
  const saved = myLessons(), have = new Set(saved.map((l) => l.id));
  const mine = saved.map((l) => ({ ...l, level: l.level ?? fresh.find((r) => r.id === l.id)?.level })).filter(fits);
  fresh = fresh.filter((l) => !have.has(l.id) && fits(l));
  const book = (l) => {
    const w = el('div', 'book'), b = el('button'), info = el('span', 'info'), n = doneCount(l);
    info.append(el('strong', '', l.title), el('small', 'muted', `${l.topic}${l.level ? ` · Zorluk ${l.level}` : ''}${isComplete(l) ? ' · ✅ Tamamlandı' : n ? ` · ${n}/5 bölüm` : ''}`));
    b.append(picture(l), info);
    b.onclick = () => openLesson(structuredClone(l));
    w.append(b);
    if (!l.id.startsWith('r-')) {
      const d = el('button', 'del', '🗑️');
      d.setAttribute('aria-label', `Sil: ${l.title}`);
      d.onclick = () => {
        if (!confirm(`“${l.title}” dersi silinsin mi? Geri alınamaz.`)) return;
        store.set('deleted', { ...store.get('deleted', {}), [l.id]: Date.now() });
        store.set('lessons', myLessons().filter((x) => x.id !== l.id));
        renderLibrary();
      };
      w.append(d);
    }
    return w;
  };
  const root = $('shelves');
  root.replaceChildren();
  const shelf = (title, list, closed) => {
    if (!list.length) return;
    const grid = el('div', 'shelf');
    grid.append(...list.map(book));
    if (!closed) return root.append(el('h2', '', title), grid);
    const d = el('details');
    d.append(el('summary', '', title), grid);
    root.append(d);
  };
  if (problem) root.append(el('p', 'muted', problem));
  shelf('Devam edenler', mine.filter((l) => !isComplete(l)));
  shelf('Yeni dersler', fresh);
  if (!fresh.length && !problem) root.append(el('p', 'muted', 'Bu seçimde okunmamış hazır ders yok. Yukarıdan yeni bir ders üretebilir ya da “Hepsi”ni seçebilirsin.'));
  const finished = mine.filter(isComplete);
  shelf(`✅ Tamamladıklarım (${finished.length})`, finished, true);
}

async function newLesson(topic, ownText, level = makeLevel()) {
  $('topicDialog').close();
  const root = $('lesson');
  const ctrl = abort = new AbortController();
  lesson = null;
  root.replaceChildren(el('p', 'muted', 'Yeni ders yazılıyor, birkaç saniye sürebilir…'));
  show('lesson', '📖 Okuma dersi');
  try {
    // Aynı konu tekrar gelmesin: hazır ve daha önce üretilmiş bütün başlıklar.
    const known = await readyLessons().catch(() => []);
    const recent = [...new Set([...store.get('titles', []).map((x) => x.t), ...known.map((l) => l.title)])];
    const ask = ownText ? `<text>\n${ownText}\n</text>`
      : `Topic: ${topic === 'Sürpriz konu' ? 'choose something surprising, preferably about technology or science' : topic}. Choose a different subject from all of these: ${recent.join('; ')}`;
    const out = await gemini({
      system: lessonPrompt(!!ownText, level), schema: LESSON_SCHEMA, models: LESSON_MODELS, signal: ctrl.signal,
      contents: [{ role: 'user', parts: [{ text: ask }] }],
    });
    if (ctrl.signal.aborted) return;
    if (ownText) out.article = splitParagraphs(ownText);
    if (!out.article?.length) throw new ApiError('Metin boş geldi.');
    store.set('titles', [{ t: out.title, at: Date.now() }, ...store.get('titles', []).filter((x) => x.t !== out.title)].slice(0, 80));
    const { category, ...rest } = out;
    openLesson({ ...rest, id: `g-${Date.now()}`, topic: CATEGORIES.includes(topic) ? topic : category, level: ownText ? undefined : level, own: !!ownText, reads: {}, done: {} });
    drawPicture(lesson);
  } catch (e) {
    if (ctrl.signal.aborted) return;
    const b = el('button', 'primary', 'Tekrar dene');
    b.onclick = () => newLesson(topic, ownText, level);
    root.replaceChildren(el('p', '', errorText(e)), b);
  }
}

// Görsel arkadan gelir; gelmezse genel kitap görseli kalır.
async function drawPicture(l) {
  try {
    const { svg } = await gemini({
      system: PICTURE_PROMPT, schema: PICTURE_SCHEMA,
      contents: [{ role: 'user', parts: [{ text: `${l.title}\n${l.article.join('\n').slice(0, 1500)}` }] }],
    });
    const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
    if (root.nodeName !== 'svg' || svg.length > 40000) return;
    root.setAttribute('width', 800); root.setAttribute('height', 500); // <img> içinde açılır: betik ve dış bağlantı çalışmaz
    const clean = new XMLSerializer().serializeToString(root);
    const test = new Image();
    test.src = pictureOf({ svg: clean });
    await test.decode();
    if (!myLessons().some((x) => x.id === l.id)) return; // bu arada silinmiş
    if (lesson?.id === l.id) l = lesson; else l = myLessons().find((x) => x.id === l.id);
    l.svg = clean;
    saveLesson(l);
    if (lesson === l && !$('lesson').hidden) $('lesson').querySelector('.figure').src = pictureOf(l);
  } catch { /* görsel isteğe bağlı */ }
}

let playing = null; // o an okunan metnin düğmesi
function listenButton(text, label = '🔊 Dinle', cls = 'pill') {
  const b = el('button', cls, label);
  if (label === '🔊') b.setAttribute('aria-label', `Dinle: ${text}`);
  b.onclick = async () => {
    if (rec) return;
    if (playing === b) return hush();
    playing = b;
    b.textContent = '⏹️';
    await Promise.race([speak(text), new Promise((r) => { b.stopped = r; })]);
    b.textContent = label;
    if (playing === b) playing = null;
  };
  return b;
}

const CLARITY = { clear: '🟢 Net ve anlaşılır', mostly_clear: '🟡 Genelde anlaşılır', needs_practice: '🟠 Biraz daha çalış' };

function resultNode(r) {
  const d = el('div', 'result');
  d.append(el('div', '', CLARITY[r.level] ?? ''), el('p', 'muted', r.comment));
  for (const w of r.words) {
    const row = el('div', 'pair');
    row.append(el('span', 'right', w.word), ` ${w.ipa} `, listenButton(w.word, '🔊', 'say'));
    if (w.said) row.append(el('span', 'muted', `senden duyulan: ${w.said}`));
    row.append(el('p', 'muted', w.tip));
    d.append(row);
  }
  if (r.skipped.length) d.append(el('p', 'muted', `Atlanan veya değişen: ${r.skipped.join(', ')}`));
  return d;
}

// Dinle + Oku düğmeleri ve telaffuz sonucu. onResult metindeki işaretleri ve tikleri günceller.
function readTools(key, text, { label = 'Oku', listen = 'Dinle', max, onResult } = {}) {
  const l = lesson;
  const box = el('div'), tools = el('div', 'tools'), note = el('span', 'muted'), out = el('div');
  const mic = el('button', 'pill');
  note.setAttribute('role', 'status');
  const showResult = () => {
    const r = l.reads[key];
    if (!r) return;
    out.replaceChildren(resultNode(r));
  };
  const target = {
    alive: () => lesson === l && box.isConnected && !$('lesson').hidden,
    state(s, msg) {
      mic.textContent = s === 'recording' ? '⏹️ Bitir' : l.reads[key] ? '🎙️ Tekrar oku' : `🎙️ ${label}`;
      mic.classList.toggle('live', s === 'recording');
      mic.disabled = s === 'thinking';
      note.textContent = msg ?? (s === 'thinking' ? 'Telaffuzuna bakıyorum…' : '');
    },
    tick(time) { note.textContent = `Dinliyorum ${time}`; },
    async onAudio(part, seconds) {
      const ctrl = abort = new AbortController();
      try {
        const r = await gemini({
          system: readPrompt(settings.explain, max), schema: READ_SCHEMA, signal: ctrl.signal,
          contents: [{ role: 'user', parts: [{ text: `<TARGET>${text}</TARGET>` }, part] }],
        });
        if (!target.alive()) return;
        if (!r.heard?.trim()) return target.state('idle', 'Seni net duyamadım, tekrar okur musun?');
        const inText = new Set(markWords(text, r.words.map((w) => w.word)).filter((x) => x.bad).map((x) => x.t.toLowerCase().replace(/’/g, "'")));
        r.words = r.words.filter((w) => inText.has(w.word.toLowerCase().replace(/’/g, "'")));
        r.at = Date.now();
        l.reads[key] = r;
        saveLesson(l);
        addSeconds(seconds);
        const names = new Set(r.words.map((w) => w.word.toLowerCase()));
        store.set('words', [...[...names].map((w) => ({ w, at: Date.now() })), ...store.get('words', []).filter((x) => !names.has(x.w))].slice(0, 40));
        target.state('idle');
        showResult();
        onResult?.();
      } catch (e) {
        if (!ctrl.signal.aborted && target.alive()) target.state('idle', errorText(e));
      }
    },
  };
  mic.onclick = () => {
    if (rec) { if (rec.target === target) stopRecording(); return; }
    if (!settings.key) return openSettings();
    record(target);
  };
  tools.append(listenButton(text, `🔊 ${listen}`), mic, note);
  box.append(tools, out);
  target.state('idle');
  showResult();
  return box;
}

function setDone(l, id, value) {
  const before = isComplete(l);
  l.done[id] = value;
  (l.doneAt ??= {})[id] = Date.now();
  saveLesson(l);
  if (lesson === l) paintSteps(!before && isComplete(l));
}

// Üstteki bölüm şeridini, numaraları/tikleri ve düğmeleri günceller.
function paintSteps(justFinished) {
  const l = lesson, root = $('lesson');
  if (!root.querySelector('#steps')) return;
  Object.entries(STEPS).forEach(([id, st], i) => {
    const done = !!l.done[id], box = root.querySelector(`[data-step=${id}]`), chip = root.querySelector(`[data-chip=${id}]`);
    box.classList.toggle('done', done);
    chip.classList.toggle('done', done);
    chip.textContent = `${done ? '✓' : i + 1} ${st.title}`;
    box.querySelector('.badge').textContent = done ? '✓' : i + 1;
    box.querySelector('.finish').textContent = done ? '✅ Tamamlandı · geri al' : 'Bu bölümü tamamladım';
  });
  const all = isComplete(l);
  $('cheer').hidden = !all;
  if (justFinished && all) $('cheer').scrollIntoView({ block: 'center' });
}

function renderLesson(focus) {
  const l = lesson, root = $('lesson');
  show('lesson', '📖 Okuma dersi');
  const strip = el('nav'); strip.id = 'steps'; strip.setAttribute('aria-label', 'Bölümler');
  root.replaceChildren(strip);
  const boxes = {};
  Object.entries(STEPS).forEach(([id, st]) => {
    const box = el('section', 'step'), head = el('header'), h = el('h2', '', st.title);
    box.dataset.step = id;
    h.append(el('small', '', st.desc));
    head.append(el('span', 'badge'), h);
    const body = el('div'), foot = el('footer'), fin = el('button', 'pill finish');
    fin.onclick = () => setDone(l, id, !l.done[id]);
    foot.append(fin);
    box.append(head, body, foot);
    root.append(box);
    boxes[id] = body;
    const chip = el('button');
    chip.dataset.chip = id;
    chip.onclick = () => box.scrollIntoView();
    strip.append(chip);
  });

  // Makale: tek parça metin, yanında görsel.
  const title = el('h3', 'headline', l.title); title.lang = 'en';
  boxes.article.append(picture(l, 'figure'));
  if (l.level) boxes.article.append(el('span', 'level', `Zorluk ${l.level} · ${LEVELS[l.level].cefr} · ${l.topic}`));
  boxes.article.append(title);
  const vocab = l.vocabulary.map((v) => v.word);
  const paras = l.article.map((text, i) => {
    const p = el('p', 'para'); p.lang = 'en';
    return { text, p, paint() {
      const r = [l.reads.all, l.reads[`p${i}`]].filter(Boolean).sort((a, b) => b.at - a.at)[0]; // son okuma geçerli
      const known = markWords(text, vocab);
      p.replaceChildren(...markWords(text, r?.words.map((w) => w.word) ?? []).map((x, j) =>
        x.bad ? el('mark', '', x.t) : known[j].bad ? el('b', '', x.t) : document.createTextNode(x.t)));
    } };
  });
  const onRead = () => {
    paras.forEach((x) => x.paint());
    if (!l.done.article && (l.reads.all || paras.every((_, i) => l.reads[`p${i}`]))) setDone(l, 'article', true);
  };
  const small = [];
  paras.forEach((x, i) => {
    x.paint();
    const t = el('div', 'ptools'); t.hidden = true;
    t.append(readTools(`p${i}`, x.text, { label: 'Bu paragrafı oku', onResult: onRead }));
    small.push(t);
    boxes.article.append(x.p, t);
  });
  const reader = el('div', 'reader'), split = el('label', 'check'), box = el('input');
  box.type = 'checkbox';
  box.onchange = () => { if (rec) stopRecording(true); hush(); small.forEach((t) => { t.hidden = !box.checked; }); };
  split.append(box, 'Paragraf paragraf çalış');
  reader.append(readTools('all', l.article.join(' '), { label: 'Metni oku', listen: 'Metni dinle', max: 10, onResult: onRead }), split);
  boxes.article.append(reader);

  const grid = el('div', 'vocab');
  l.vocabulary.forEach((v, i) => {
    const c = el('div', 'card'), top = el('div');
    top.append(el('strong', '', v.word), ` ${v.ipa} `, el('span', 'muted', v.pos), listenButton(v.word, '🔊', 'say'));
    const ex = el('p', '', v.example); ex.lang = 'en';
    c.append(top, el('div', '', v.definition), el('div', 'muted', v.tr), ex, readTools(`v${i}`, v.example, {
      onResult: () => { if (!l.done.vocabulary && l.vocabulary.every((_, j) => l.reads[`v${j}`])) setDone(l, 'vocabulary', true); },
    }));
    grid.append(c);
  });
  boxes.vocabulary.append(grid);

  for (const [id, sec] of Object.entries(SECTIONS)) {
    const ol = el('ol');
    ol.lang = 'en';
    l[id].forEach((q) => ol.append(el('li', '', q)));
    const b = el('button', 'primary', '🎙️ Konuşarak cevapla');
    b.onclick = () => {
      stopAll();
      const { title: name, article } = l;
      start('reading', `${sec.title}: ${name}`, { section: id, lessonId: l.id, lesson: { title: name, article, [id]: l[id] } });
    };
    boxes[id].append(ol, b);
  }

  const cheer = el('div', 'card'); cheer.id = 'cheer';
  const next = el('button', 'primary', 'Yeni bir ders seç');
  next.onclick = goBack;
  cheer.append(el('h2', '', '🎉 Dersi tamamladın!'), el('p', 'muted', 'Bu metin artık “Tamamladıklarım” bölümünde.'), next);
  root.append(cheer, el('p', 'muted', 'Telaffuz değerlendirmesi yapay zekâ tahminidir; bazen yanılabilir.'));
  paintSteps();
  root.scrollTop = 0;
  if (focus) (isComplete(l) ? cheer : root.querySelector(`[data-step=${focus}]`)).scrollIntoView();
}

/* ---------- Eşitleme ---------- */

function syncOn() { return !!(settings.syncRepo && settings.syncToken); } // açılıştaki veri dönüşümü de çağırır
function queueSync(ms = 15000) {
  if (applying || !syncOn()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, ms);
}

// Yapıştırılan metinler gönderilmez; hazır derslerin yalnızca ilerlemesi gönderilir.
function packState() {
  const lessons = {};
  for (const l of myLessons()) {
    if (l.own) continue;
    const { id, at, reads, done, doneAt } = l;
    lessons[id] = id.startsWith('r-') ? { id, at, reads, done, doneAt: doneAt ?? {} } : l;
  }
  const out = { v: 1, days: store.get('days', {}), deleted: store.get('deleted', {}), lessons };
  for (const k of Object.keys(LIST_KEYS)) out[k] = store.get(k, []);
  return JSON.parse(JSON.stringify(out));
}

function applyState(state) {
  if (canonical(mergeState(packState(), EMPTY)) === canonical(state)) return;
  const list = myLessons().filter((l) => l.own);
  for (const l of Object.values(state.lessons)) {
    if (!l.id.startsWith('r-')) { list.push(l); continue; }
    const base = ready.find((r) => r.id === l.id); // daha yeni sürümün dersi olabilir: burada atla, bulutta kalır
    if (base) list.push({ ...structuredClone(base), ...l });
  }
  applying = true;
  try {
    for (const k of ['days', 'deleted', ...Object.keys(LIST_KEYS)]) store.set(k, state[k]);
    store.set('lessons', list.sort((a, b) => b.at - a.at));
  } finally { applying = false; }
  const open = lesson && list.find((l) => l.id === lesson.id);
  if (open) { Object.assign(lesson, open); if (!$('lesson').hidden) paintSteps(); }
  if (!$('home').hidden) renderHome();
  if (!$('library').hidden) renderLibrary();
}

async function syncNow() {
  if (!syncOn()) return;
  if (syncing) { again = true; return; }
  clearTimeout(syncTimer);
  syncTimer = 0;
  syncing = true;
  const info = (t) => { $('syncInfo').textContent = t; };
  info('☁️ Eşitleniyor…');
  try {
    await readyLessons();
    await syncOnce({ repo: settings.syncRepo, token: settings.syncToken, read: packState, write: applyState });
    info(`☁️ Eşitlendi · ${new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}`);
  } catch (e) {
    info(`⚠️ ${e instanceof SyncError ? e.message : 'Eşitlenemedi. İnternet gelince yeniden denenecek.'}`);
  } finally {
    syncing = false;
    if (again) { again = false; queueSync(1000); }
  }
}
// Uygulamaya dönünce öbür cihazın değişikliklerini al, çıkarken bekleyenleri gönder.
document.addEventListener('visibilitychange', () => { if (!document.hidden || syncTimer) syncNow(); });
window.addEventListener('online', () => syncNow());

/* ---------- Ana sayfa ve ayarlar ---------- */

function renderHome() {
  show('home');
  $('setup').hidden = !!settings.key;
  const days = sumDays(store.get('days', {}));
  const total = Object.values(days).reduce((a, b) => a + b, 0);
  const stat = (n, t) => { const d = el('div'); d.append(el('b', '', n), ` ${t}`); return d; };
  $('stats').replaceChildren(stat(`🔥 ${streak(Object.keys(days))}`, 'gün seri'), stat(Math.round((days[dayKey()] ?? 0) / 60), 'dk bugün'), stat(Math.round(total / 60), 'dk toplam'));
  const cur = store.get('current', null);
  $('resume').hidden = !cur;
  if (cur) $('resume').textContent = `▶ Kaldığın yerden devam et: ${cur.topic}`;
  const last = myLessons().find((l) => !isComplete(l));
  $('resumeLesson').hidden = !last;
  if (last) $('resumeLesson').textContent = `📖 Yarım kalan dersin (${doneCount(last)}/5): ${last.title}`;
  const words = store.get('words', []);
  $('wordbook').hidden = !words.length;
  $('wordbookList').replaceChildren(...words.slice(0, 20).map(({ w }) => listenButton(w, w)));
  const list = store.get('mistakes', []);
  $('notebook').hidden = !list.length;
  const card = el('div', 'card');
  card.append(...list.slice(0, 15).map(pair));
  $('notebookList').replaceChildren(card);
}

for (const [id, m] of Object.entries(MODES)) {
  const b = el('button', 'card'), t = el('span');
  t.append(el('strong', '', m.title), el('small', '', m.desc));
  b.append(el('span', 'emoji', m.icon), t);
  const choose = () => {
    if (!settings.key) return openSettings();
    const begin = (topic) => (id === 'reading' ? newLesson(topic) : start(id, topic));
    $('topicTitle').textContent = id === 'reading' ? 'Kendi konun veya metnin' : m.title;
    $('topics').replaceChildren(...m.topics.map((topic) => {
      const p = el('button', 'pill', topic); p.onclick = () => begin(topic); return p;
    }));
    $('customInput').value = '';
    $('customTopic').onsubmit = (e) => { e.preventDefault(); const v = $('customInput').value.trim(); if (v) begin(v); };
    $('ownText').hidden = id !== 'reading';
    $('ownInput').value = '';
    $('topicDialog').showModal();
  };
  b.onclick = id === 'reading' ? renderLibrary : choose;
  if (id === 'reading') $('ownLesson').onclick = choose;
  $('modes').append(b);
}

function fillVoices() {
  const list = voices();
  $('voice').replaceChildren(...(list.length ? list.map((v) => new Option(v.name, v.voiceURI)) : [new Option('İngilizce ses bulunamadı – Edge veya Chrome ile aç', '')]));
  $('voice').value = list.some((v) => v.voiceURI === settings.voice) ? settings.voice : (list[0]?.voiceURI ?? '');
}
const showRate = () => { $('rateVal').textContent = `${Number($('rate').value).toFixed(2)}×`; };

function openSettings() {
  stopRecording(true);
  hush();
  if (state === 'speaking') setState('idle');
  $('key').value = settings.key;
  $('rate').value = settings.rate;
  $('handsfree').checked = settings.handsfree;
  $('explain').value = settings.explain;
  $('speed').value = settings.speed;
  const owner = location.hostname.match(/^([\w-]+)\.github\.io$/)?.[1];
  $('syncRepo').value = settings.syncRepo || (owner ? `${owner}/talk2me-data` : '');
  $('syncToken').value = settings.syncToken;
  fillVoices(); showRate();
  $('settings').showModal();
}
$('saveSettings').onclick = () => {
  Object.assign(settings, {
    key: $('key').value.trim(), voice: $('voice').value, rate: Number($('rate').value),
    handsfree: $('handsfree').checked, explain: $('explain').value, speed: $('speed').value,
    syncRepo: $('syncRepo').value.trim(), syncToken: $('syncToken').value.trim(),
  });
  store.set('settings', settings);
  $('settings').close();
  $('setup').hidden = !!settings.key;
  if (!syncOn()) $('syncInfo').textContent = '';
  syncNow();
};
$('settings').onclose = hush;
$('rate').oninput = showRate;
$('testVoice').onclick = () => speak("Hey! So, what have you been up to lately?", { voice: $('voice').value, rate: Number($('rate').value) });
if (synth) synth.onvoiceschanged = () => { if ($('settings').open) fillVoices(); };

function applyText() {
  document.body.classList.toggle('hide-text', !settings.showText);
  $('toggleText').textContent = settings.showText ? 'Yazı açık' : 'Yazı kapalı';
  $('toggleText').setAttribute('aria-pressed', settings.showText);
}
$('toggleText').onclick = () => {
  settings.showText = !settings.showText;
  store.set('settings', settings);
  applyText();
  document.querySelectorAll('.fix').forEach((d) => { if (d.tagName === 'DETAILS') d.open = settings.showText; });
};

document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });
$('openSettings').onclick = $('setupBtn').onclick = openSettings;
$('ownText').onsubmit = (e) => { e.preventDefault(); const v = $('ownInput').value.trim(); if (v) newLesson(null, v); };
$('back').onclick = goBack;
$('resumeLesson').onclick = () => { const l = myLessons().find((x) => !isComplete(x)); if (l) openLesson(l); };
$('resume').onclick = () => {
  if (!settings.key) return openSettings();
  session = store.get('current', null);
  if (!session) return;
  lesson = (session.lessonId && myLessons().find((l) => l.id === session.lessonId)) || null;
  openChat();
};
$('mic').onclick = () => (state === 'recording' ? stopRecording() : startRecording());
$('cancel').onclick = () => stopRecording(true);
$('hint').onclick = hint;
$('finish').onclick = finish;
$('replay').onclick = () => { const m = session.messages.findLast((x) => x.role === 'model'); if (m) sayReply(m.text); };
$('typeForm').onsubmit = (e) => {
  e.preventDefault();
  const text = $('typeInput').value.trim();
  if (!text || state === 'thinking' || state === 'recording') return;
  $('typeInput').value = '';
  hush();
  sendTurn({ text });
};

applyText();
renderHome();
syncNow();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
