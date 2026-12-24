import {
  FAST_MODELS, SMART_MODELS, LESSON_MODELS, MODES, SECTIONS, STEPS, systemPrompt, reportPrompt, hintPrompt, TURN_SCHEMA, HINT_SCHEMA, REPORT_SCHEMA,
  livePrompt, checkPrompt, CHECK_SCHEMA, LIVE_OPENING, CUE_CARDS,
  LESSON_SCHEMA, READ_SCHEMA, lessonPrompt, readPrompt, markWords, knownWords, splitParagraphs,
  doneCount, isComplete, upsertLesson, slim, isReady, dailyPick, CATS, CATEGORIES, LEVELS, levelOf,
  partialString, readyLength, sseParser, splitSentences, encodeWav, wavFile, joinPcm, base64, dayKey, streak,
} from './logic.js';
import { EMPTY, LIST_KEYS, canonical, mergeState, sumDays, syncOnce, SyncError } from './sync.js';
import * as cloud from './cloud.js';
import { $, el, icon, face } from './dom.js';
import { liveSupported, wakeAudio, restAudio, micContext, tapMic, player, openLive, LiveError } from './live.js';
import { me, prefix, avatar, signOut, newPassword } from './account.js';

const ns = prefix(me); // bu hesabın kayıt adlarının başı
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(ns + k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem(ns + k, JSON.stringify(v)); if (k in EMPTY && k !== 'v') queueSync(); },
  del(k) { localStorage.removeItem(ns + k); },
};

// reply: 'live' canlı ses, 'fast' ve 'smart' normal istek (canlı aksarsa da kullanılır).
const settings = { key: '', voice: '', liveVoice: 'Kore', rate: 1, handsfree: false, explain: 'tr', reply: store.get('settings', {}).speed === 'smart' ? 'smart' : 'live', showText: true, cat: '', me: '', level: '', at: 0, ...store.get('settings', {}) };
// me: kişinin seviyesi (sohbet ve düzeltmeler). level: kitaplıktaki seçim, '' hepsi.
if (settings.level) settings.level = levelOf(settings.level);
settings.me = levelOf(settings.me) || settings.level || 'B2';
let syncTimer = 0, syncing = false, again = false, applying = false, syncedAt = null, keyAt = 0, barred = false; // eşitleme durumu; keyAt: ortak anahtara son bakış, barred: üyelikten çıkarıldı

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

async function gemini(ask) {
  const { system, contents, schema, signal, onText, models = SMART_MODELS } = ask;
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
  if (/api key/i.test(last.msg) || [401, 403].includes(last.status)) {
    if (await refreshKey().catch(() => false)) return gemini(ask); // yönetici anahtarı yenilemiş
    throw new ApiError(me.owner ? 'Gemini anahtarı kabul edilmedi. Ayarlar’dan yenisini gir.' : 'Ortak anahtar artık geçmiyor. Seni davet eden kişiye haber ver.');
  }
  if (last.status >= 500) throw new ApiError('Google şu an yoğun. Birazdan tekrar dene.');
  throw new ApiError(`İstek başarısız (${last.status}). ${last.msg}`);
}

const errorText = (e) => e instanceof ApiError || e instanceof cloud.CloudError ? e.message
  : e instanceof TypeError || e.name === 'TimeoutError' ? 'Bağlantı kurulamadı. İnternetini kontrol et.' : `Bir sorun oluştu: ${e.message}`;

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
let sound = null; // çalan canlı ses
function hush() {
  speakId++;
  synth?.cancel();
  playing?.stopped?.();
  sound?.stop();
  sound = null;
  if (now?.out) settle(now); // canlı cevap yarıda kesildi: gelen kadarı kayda geçsin
}

async function afterSpeech(done) {
  setState('speaking');
  if (!await done || state !== 'speaking') return;
  setState('idle');
  if (settings.handsfree && session && !document.hidden) startRecording();
}
const sayReply = (text) => afterSpeech(speak(text));

/* ---------- Mikrofon ---------- */

const MAX_SECONDS = 300, MIN_SECONDS = 0.6;
let rec = null;

// Kaydın nereye gideceği: durum gösterimi, ses seviyesi ve bitince yapılacak iş.
const chatTarget = {
  // Eller serbest: kaç ms susunca gönderilsin, hiç konuşulmazsa kaç saniyede kapansın. IELTS kartında hazırlık ve uzun cevap payı var.
  auto: () => settings.handsfree && (session?.messages.at(-1)?.card ? { pause: 3500, wait: 75 } : { pause: LEVELS[settings.me].pause, wait: 20 }),
  alive: () => !!session,
  state: (s, note) => setState(s, note),
  tick(time) { $('status').textContent = `Dinliyorum ${time} · ${settings.handsfree ? 'susunca gönderilir' : 'bitince dokun'}`; },
  level: (v) => $('mic').style.setProperty('--level', v),
  ctx: () => (liveOn() && micContext()?.state === 'running' ? micContext() : null),
  // Mikrofon açıldı: canlıysa ses hemen akmaya başlar.
  async begin(r) {
    const t = newTurn(session, { role: 'user', text: '' });
    t.conn.begin();
    r.pcm = [];
    r.turn = t;
    try {
      r.tap = await tapMic(r.source, (chunk) => { r.pcm.push(chunk); if (!t.failed) t.conn.audio(chunk); });
    } catch { dropTurn(t); }
  },
  end(r) {
    const t = r.turn;
    if (!t || t.failed) return;
    if (r.discard || r.seconds < MIN_SECONDS || !r.tap) return dropTurn(t); // yarım söz bağlantıda kalmasın
    waitReply(t);
    addMessage(t.user);
    r.flushed = r.tap.finish().then(() => { if (!t.failed) t.conn.end(); });
  },
  onAudio(part, seconds, r) {
    if (!r.turn || r.turn.failed) return sendTurn(part, seconds);
    Object.assign(r.turn, { part, seconds });
  },
};

function startRecording() {
  if (rec || state === 'thinking') return;
  $('hints').replaceChildren();
  record(chatTarget);
}

async function record(target) {
  if (rec) return;
  hush();
  const r = rec = { target, chunks: [], start: 0, spoke: false, discard: false };
  target.state('recording', 'Mikrofon açılıyor…');
  try {
    r.stream = heldMic?.active ? heldMic : await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    if (rec !== r) return;
    rec = null;
    target.state('idle', e.name === 'NotAllowedError' ? 'Mikrofon izni verilmedi. Tarayıcı ayarından izin ver.' : 'Mikrofon bulunamadı.');
    return;
  }
  if (rec !== r) return closeMic(r); // beklerken vazgeçildi
  const shared = target.ctx?.();
  r.ctx = shared ?? new AudioContext();
  r.ownCtx = !shared;
  r.source = r.ctx.createMediaStreamSource(r.stream);
  const analyser = r.ctx.createAnalyser();
  r.source.connect(analyser);
  if (shared) await target.begin(r);
  if (rec !== r) return closeMic(r);
  r.recorder = new MediaRecorder(r.stream);
  r.recorder.ondataavailable = (e) => e.data.size && r.chunks.push(e.data);
  r.recorder.onstop = () => finishRecording(r);
  const data = new Float32Array(analyser.fftSize);
  r.start = Date.now();
  let lastLoud = r.start, noise = 0.01;
  r.recorder.start();
  r.timer = setInterval(() => {
    analyser.getFloatTimeDomainData(data);
    const rms = Math.sqrt(data.reduce((s, v) => s + v * v, 0) / data.length);
    noise = rms < noise ? rms * 0.5 + noise * 0.5 : noise * 0.995 + rms * 0.005;
    const at = Date.now(), sec = (at - r.start) / 1000;
    if (rms > Math.max(0.012, noise * 2.5) && sec > 0.3) { lastLoud = at; r.spoke = true; } // ilk an botun sesinin kuyruğu olabilir
    target.level?.(Math.min(1, rms * 8));
    target.tick(`${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`);
    const auto = target.auto?.();
    if (sec >= MAX_SECONDS) stopRecording();
    else if (auto) {
      if (r.spoke && at - lastLoud > auto.pause) stopRecording();
      else if (!r.spoke && sec > auto.wait) stopRecording(true);
    }
  }, 80);
}

// "Eller serbest"te mikrofon sohbet boyunca açık kalır; her turda yeniden açılmasını bekletmez.
let heldMic = null;
function releaseMic() {
  if (rec?.stream === heldMic) return;
  heldMic?.getTracks().forEach((t) => t.stop());
  heldMic = null;
}
function closeMic(r) {
  clearInterval(r.timer);
  if (r.turn && !r.discard && settings.handsfree && session && !document.hidden) heldMic = r.stream;
  else {
    r.stream?.getTracks().forEach((t) => t.stop());
    if (heldMic === r.stream) heldMic = null;
  }
  r.source?.disconnect();
  if (r.ownCtx) r.ctx.close();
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
  r.target.end?.(r);
}

async function finishRecording(r) {
  closeMic(r);
  const t = r.target;
  if (r.discard || !t.alive()) return;
  if (r.seconds < MIN_SECONDS) return t.state('idle', 'Çok kısa oldu, tekrar dener misin?');
  if (!r.turn || r.turn.failed) t.state('thinking'); // canlıda cevap çoktan başlamış olabilir
  try {
    await r.flushed; // sözün son parçası da kayda girsin
    const wav = r.pcm?.length ? base64(wavFile(joinPcm(r.pcm), 16000)) : await toWav(new Blob(r.chunks, { type: r.recorder.mimeType }));
    if (t.alive()) t.onAudio({ inlineData: { mimeType: 'audio/wav', data: wav } }, r.seconds, r);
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
  return base64(encodeWav((await off.startRendering()).getChannelData(0), 16000));
}

/* ---------- Sohbet ---------- */

function addSeconds(seconds) {
  const all = store.get('days', {}), d = (all[device] ??= {});
  d[dayKey()] = (d[dayKey()] ?? 0) + seconds;
  store.set('days', all);
}

const OPENING = { role: 'user', parts: [{ text: '(The session starts now. Open the conversation in "reply". Leave transcript and corrections empty.)' }] };
const history = (s) => [OPENING, ...s.messages.filter((m) => m.text).slice(-40).map((m) => ({ role: m.role, parts: [{ text: m.text }] }))];

function setState(s, note) {
  state = s;
  const labels = { idle: 'Konuşmak için dokun', recording: 'Dinliyorum…', thinking: 'Düşünüyor…', speaking: 'Konuşuyor · araya girmek için dokun' };
  $('status').textContent = note ?? labels[s];
  face($('mic'), s === 'recording' ? 'stop' : 'mic').classList.toggle('live', s === 'recording');
  $('mic').setAttribute('aria-label', s === 'recording' ? 'Bitir ve gönder' : 'Konuş');
  $('mic').disabled = s === 'thinking';
  $('cancel').hidden = s !== 'recording';
  for (const id of ['hint', 'replay', 'finish', 'typeInput']) $(id).disabled = s === 'thinking' || s === 'recording';
}

const recurring = () => store.get('mistakes', []).slice(0, 8).map((m) => `"${m.wrong}" → "${m.right}"`);
const realFixes = (list) => (list ?? []).filter((c) => c.wrong && c.right && c.wrong !== c.right);
const keep = (s) => { if (session === s) store.set('current', s); };

// part: null ise sohbeti bot açar.
async function sendTurn(part, seconds = 0) {
  const s = session;
  if (liveOn()) wakeAudio();
  setState('thinking');
  retry = null;
  $('hints').replaceChildren();
  await turn; // bot konuşurken araya girildiyse önceki turun kaydı tamamlansın
  if (session !== s) return;
  if (!part?.inlineData && liveOn()) return sayLive(s, part); // sesli söz canlıda zaten akmıştır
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
    const out = await gemini({
      system: systemPrompt({ ...s, explain: settings.explain, level: settings.me, recurring: recurring() }),
      contents: part ? [...history(s), { role: 'user', parts: [part] }] : history(s),
      schema: TURN_SCHEMA, signal: ctrl.signal,
      models: settings.reply === 'smart' ? SMART_MODELS : FAST_MODELS,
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
      user.corrections = realFixes(out.corrections);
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

/* ---------- Canlı sohbet ---------- */

// Tur: { s, conn, before, say, user, bot, out, pcm, part, seconds, sentAt, timer, saved, failed }
// say: null sohbeti bot açar, { text } yazılı söz, undefined sesli söz.
let live = null;      // açık bağlantı
let now = null;       // süren ya da son canlı tur
let liveAfter = 0;    // sorun çıktıysa bu ana kadar normal yoldan git
let liveFails = 0;    // üst üste kaç kez; her seferinde daha uzun ara verilir
let liveProblem = ''; // Ayarlar'da gösterilen son sorun
let clip = null;      // son cevabın sesi, "Tekrarla" için
const REPLY_WAIT = 7000;
function liveOn() { return settings.reply === 'live' && liveSupported && Date.now() >= liveAfter; }

function connectLive(s) {
  if (live?.usable) return live;
  live?.close();
  const mine = (f) => (...a) => { if (now?.conn === c) f(now, ...a); };
  const c = live = openLive({
    key: settings.key, voice: settings.liveVoice,
    system: livePrompt({ ...s, level: settings.me, rate: settings.rate, recurring: recurring() }),
    on: {
      heard: mine((t, x) => { if (t.user && !t.say) { t.user.text = (t.user.text + x).trimStart(); paint(t.user); } }),
      text: mine((t, x) => {
        t.bot.text = (t.bot.text + x).trimStart();
        if (s.card && !s.cardShown && /here(?:['’]s| is) (?:your|the) (?:cue )?card|minute to (?:prepare|think|plan)/i.test(t.bot.text)) { t.bot.card = s.card; s.cardShown = true; }
        if (nodeOf.has(t.bot)) paint(t.bot); else addMessage(t.bot);
      }),
      audio: mine(liveAudio),
      done: mine(liveDone),
      close(e) { if (live === c) live = null; mine(failLive)(e); },
    },
  });
  return c;
}
const dropLive = () => { live?.close(); live = null; };

function newTurn(s, user, say) {
  settle(now);
  const before = s.messages.findLast((m) => m.role === 'model')?.text ?? '';
  return now = { s, conn: connectLive(s), before, say, user, bot: { role: 'model', text: '' }, out: null, pcm: [], seconds: 0 };
}
function dropTurn(t) {
  clearTimeout(t.timer);
  t.failed = true;
  if (now === t) now = null;
  dropLive();
}

// Yazılı söz ya da açılış.
function sayLive(s, part) {
  const t = newTurn(s, part && { role: 'user', text: part.text }, part);
  t.conn.text(part ? part.text : LIVE_OPENING);
  if (t.user) addMessage(t.user);
  waitReply(t);
}
function waitReply(t) {
  setState('thinking');
  t.sentAt = performance.now();
  t.timer = setTimeout(() => failLive(t, new LiveError(0, 'cevap gecikti')), REPLY_WAIT);
}

function liveAudio(t, pcm, rate) {
  if (t.saved) return; // araya girildi
  if (!t.out) {
    clearTimeout(t.timer);
    store.set('lag', [Math.round(performance.now() - t.sentAt), ...store.get('lag', [])].slice(0, 10));
    liveFails = 0;
    t.out = sound = player();
    t.out.done.then(() => settle(t));
    afterSpeech(t.out.done);
  }
  t.pcm.push(pcm);
  t.out.push(pcm, rate);
}
function liveDone(t) {
  if (t.out) { t.out.end(); review(t); }
  else if (t.sentAt && !t.saved) { // sessiz kaldıysa uzun bekletme
    clearTimeout(t.timer);
    t.timer = setTimeout(() => failLive(t, new LiveError(0, 'boş cevap')), 2500);
  }
}

// Canlı yol tıkandı: aynı söz normal istekle gider, canlı bir süre denenmez.
function failLive(t, e) {
  if (t.saved || t.failed) return;
  if (t.out) return liveDone(t); // cevap başlamıştı: gelen kadarı çalınır
  dropTurn(t);
  liveProblem = e.message;
  liveAfter = e.again ? 0 : Date.now() + 120000 * ++liveFails;
  nodeOf.get(t.user)?.remove();
  nodeOf.get(t.bot)?.remove();
  if (session !== t.s) return;
  if (!e.again) $('log').append(el('p', 'note', 'Canlı bağlantı kurulamadı, normal hızda sürüyor.'));
  if (t.part) sendTurn(t.part, t.seconds);
  else if (t.say !== undefined) sendTurn(t.say); // sesli sözün kaydı hazır olunca onAudio gönderir
}

// Biten ya da yarıda kesilen turu kayda geçirir.
function settle(t) {
  if (!t || t.saved || t.failed || !t.out) return;
  t.saved = true;
  if (t.user) {
    t.s.messages.push(t.user);
    t.s.seconds += t.seconds;
    addSeconds(t.seconds);
  }
  t.s.messages.push(t.bot);
  clip = { m: t.bot, pcm: t.pcm };
  keep(t.s);
  review(t);
}

// Düzeltmeler cevap geldikten sonra, arka planda istenir. İleti → süren iş ya da yeniden deneme işlevi.
const reviews = new Map();
function review(t) {
  const { s, user } = t, part = t.part ?? t.say;
  if (!user || !part || t.reviewed) return;
  t.reviewed = true;
  const job = (async () => {
    try {
      const out = await gemini({
        system: checkPrompt({ mode: s.mode, explain: settings.explain, level: settings.me }), schema: CHECK_SCHEMA, models: FAST_MODELS,
        contents: [{ role: 'user', parts: [{ text: `Partner: ${t.before}\nThe user's answer:` }, part] }],
      });
      reviews.delete(user);
      if (t.part && out.transcript) user.text = out.transcript; // hataları olduğu gibi yazan döküm
      user.corrections = realFixes(out.corrections);
      user.better = out.better || '';
    } catch {
      reviews.set(user, () => { t.reviewed = false; review(t); });
    }
    paint(user);
    keep(s);
  })();
  reviews.set(user, job);
  paint(user);
}
const reviewsDone = () => Promise.race([Promise.allSettled([...reviews.values()].filter((x) => x instanceof Promise)), new Promise((r) => { setTimeout(r, 6000); })]);

function pair(c) {
  const d = el('div', 'pair');
  d.append(el('span', 'wrong', c.wrong), ' → ', el('span', 'right', c.right));
  if (c.type === 'pronunciation') d.append(' ', el('span', 'tag', 'telaffuz'));
  if (c.why) d.append(el('p', 'muted', c.why));
  return d;
}

function messageNode(m) {
  const w = el('div', `msg ${m.role}`);
  const b = el('div', 'bubble', m.text || '…');
  b.lang = 'en';
  b.onclick = () => b.classList.toggle('peek');
  w.append(b);
  if (m.card) { const c = el('div', 'card cue', m.card); c.lang = 'en'; w.append(c); }
  const n = m.corrections?.length ?? 0, job = reviews.get(m);
  if (job instanceof Promise) w.append(el('p', 'fix muted', 'Düzeltmelere bakılıyor…'));
  else if (job) {
    const again = el('button', 'link', 'Düzeltme gelmedi, tekrar dene');
    again.onclick = job;
    w.append(again);
  } else if (n || m.better) {
    const d = el('details', 'fix');
    d.open = settings.showText;
    d.append(face(el('summary'), 'pen', n ? `${n} düzeltme` : 'Daha doğal hâli'));
    m.corrections?.forEach((c) => d.append(pair(c)));
    if (m.better) { const p = el('div', 'pair'); p.append(el('span', 'tag', 'daha doğal'), ' ', el('span', 'right', m.better)); d.append(p); }
    w.append(d);
  } else if (m.corrections) w.append(face(el('div', 'fix ok'), 'check', 'Hata yok'));
  return w;
}
const nodeOf = new WeakMap(); // ileti → ekrandaki hâli
const atEnd = () => { const l = $('log'); return l.scrollHeight - l.scrollTop - l.clientHeight < 90; };
const scrollLog = () => { $('log').scrollTop = $('log').scrollHeight; };
function addMessage(m) {
  const w = messageNode(m);
  nodeOf.set(m, w);
  $('log').append(w);
  scrollLog();
  return w;
}
function redraw(old, m) {
  const w = messageNode(m), follow = atEnd(); // yukarı kaydırıp okuyanı aşağı çekme
  if (old.querySelector('.peek')) w.querySelector('.bubble').classList.add('peek');
  old.replaceWith(w);
  nodeOf.set(m, w);
  if (follow) scrollLog();
  return w;
}
function paint(m) {
  const w = nodeOf.get(m);
  if (w?.isConnected) redraw(w, m);
}
function renderLog() { $('log').replaceChildren(); session?.messages.forEach(addMessage); }

function show(view, title = '') {
  for (const v of ['home', 'chat', 'library', 'lesson', 'report']) $(v).hidden = v !== view;
  document.body.dataset.view = view;
  $('back').hidden = $('title').hidden = view === 'home';
  $('toggleText').hidden = view !== 'chat';
  $('title').textContent = title;
  document.title = title ? `${title} · Talk2Me` : 'Talk2Me';
}

let opening = 0; // en son açılmak istenen ders; geri çıkılırsa yükleneni yok say
function stopAll() {
  opening++;
  abort?.abort();
  stopRecording(true);
  hush();
  if (now) dropTurn(now);
  endLive();
  session = null;
}
function endLive() {
  dropLive();
  restAudio();
  releaseMic();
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
  if (needKey()) return;
  synth?.speak(new SpeechSynthesisUtterance('')); // iOS: sesi dokunuşla aç
  session = { mode, topic, messages: [], seconds: 0, ...extra };
  if (mode === 'ielts') {
    const n = store.get('cards', 0);
    session.card = CUE_CARDS[n % CUE_CARDS.length];
    store.set('cards', n + 1);
  }
  store.del('current');
  openChat();
  sendTurn(null);
}
function openChat() {
  show('chat', session.topic);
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
      system: hintPrompt(settings.me), models: FAST_MODELS, schema: HINT_SCHEMA, signal: ctrl.signal,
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

const transcriptText = (s) => s.messages.filter((m) => m.text).map((m) => `${m.role === 'user' ? 'USER' : 'PARTNER'}: ${m.text}`).join('\n');

/* ---------- Özet ---------- */

async function finish() {
  hush();
  const s = session;
  setState('thinking', 'Özet hazırlanıyor…');
  await turn;
  await reviewsDone();
  if (session !== s) return;
  if (!s.messages.some((m) => m.role === 'user')) { store.del('current'); return leave(); }
  const ctrl = abort = new AbortController();
  try {
    const r = await gemini({
      system: reportPrompt({ mode: s.mode, explain: settings.explain, level: settings.me }), schema: REPORT_SCHEMA, signal: ctrl.signal,
      contents: [{ role: 'user', parts: [{ text: transcriptText(s) }] }],
    });
    if (session !== s) return;
    const old = store.get('mistakes', []);
    const seen = new Set(r.mistakes.map((m) => m.right.toLowerCase()));
    store.set('mistakes', [...r.mistakes.map((m) => ({ ...m, at: Date.now() })), ...old.filter((m) => !seen.has(m.right.toLowerCase()))].slice(0, 50));
    store.del('current');
    endLive();
    session = null;
    renderReport(r, s);
  } catch (e) {
    if (!ctrl.signal.aborted && session === s) setState('idle', errorText(e));
  }
}

function renderReport(r, s) {
  const root = $('report');
  root.replaceChildren();
  const section = (title, nodes) => {
    if (!nodes.length) return;
    const c = el('section', 'panel');
    c.append(el('h2', '', title), ...nodes);
    root.append(c);
  };
  const min = Math.max(1, Math.round(s.seconds / 60));
  root.append(el('p', 'meta', `${s.seconds ? `Yaklaşık ${min} dk konuştun · ` : ''}${s.messages.filter((m) => m.role === 'user').length} cevap`), el('p', 'lead', r.summary));
  if (r.band) section('Tahmini IELTS bandı', [el('p', '', r.band)]);
  section('İyi yaptıkların', r.strengths.map((t) => face(el('p', 'point ok'), 'check', t)));
  section('Üzerinde çalış', r.focus.map((t) => face(el('p', 'point'), 'target', t)));
  section('Düzeltmeler', r.mistakes.map(pair));
  section('İşine yarayacak kalıplar', r.phrases.map((p) => { const d = el('div', 'pair'); d.append(el('b', '', p.en), el('p', 'muted', p.tr)); return d; }));
  if (s.section && lesson) { lesson.last = s.section; setDone(lesson, s.section, true); }
  const b = el('button', 'primary', lesson ? 'Derse dön' : 'Yeni sohbet');
  b.onclick = goBack;
  root.append(b);
  show('report', 'Konuşma özeti');
  root.scrollTop = 0;
}

/* ---------- Okuma dersi ---------- */

const myLessons = () => store.get('lessons', []);
const saveLesson = (l) => { l.at = Date.now(); store.set('lessons', upsertLesson(myLessons(), slim(l))); };

// Eski kayıtlar: tek ders kitaplığa taşınır, hazır derslerin cihazdaki metni ve eski çizimler atılır.
{
  const old = store.get('lesson', null);
  if (old) {
    store.set('lessons', upsertLesson(myLessons(), { id: `g-${Date.now()}`, topic: 'Okuma', at: Date.now(), ...old }));
    store.del('lesson');
  }
  if (myLessons().some((l) => l.svg || (isReady(l.id) && l.article))) store.set('lessons', myLessons().map(({ svg, ...l }) => slim(l)));
  if (settings.cat && !CATEGORIES.includes(settings.cat)) settings.cat = '';
}

let ready = null, readyJob = null, pics = {}; // hazır derslerin listesi ve görsel açıklamaları
const readyLessons = () => (readyJob ??= (async () => {
  const res = await fetch('lessons/index.json');
  if (!res.ok) throw new Error('hazır dersler yüklenemedi');
  const data = await res.json();
  pics = data.pics;
  return ready = data.lessons.map((r) => ({ ...r, topic: CATS[r.cat], reads: {}, done: {} }));
})().catch((e) => { readyJob = null; throw e; }));

const meta = (id) => ready?.find((r) => r.id === id);
// Kayıtlı ilerlemeyi dersin güncel başlık bilgisiyle birleştirir.
const withMeta = (l) => { const m = meta(l.id); return m ? { ...m, at: l.at, reads: l.reads, done: l.done, doneAt: l.doneAt, last: l.last } : l; };

const texts = {}; // kategori → metinler; ilk ders açılınca iner
async function fullLesson(l) {
  l = structuredClone(myLessons().find((x) => x.id === l.id) ?? l);
  if (!isReady(l.id)) return l;
  await readyLessons();
  const m = meta(l.id);
  if (!m) throw new Error('ders bu sürümde yok');
  texts[m.cat] ??= fetch(`lessons/${m.cat}.json`).then((r) => { if (!r.ok) throw new Error('ders yüklenemedi'); return r.json(); })
    .catch((e) => { delete texts[m.cat]; throw e; });
  const t = structuredClone((await texts[m.cat])[l.id]);
  return { ...withMeta(l), ...t, vocabulary: t.vocabulary.map(([word, pos, ipa, definition, tr, example]) => ({ word, pos, ipa, definition, tr, example })) };
}

const CAT_ICON = { ai: 'chip', cyber: 'lock', space: 'orbit', science: 'flask', work: 'briefcase', protocol: 'globe', history: 'column', mind: 'spiral', green: 'leaf' };
const iconOf = (l) => (l.own ? 'doc' : CAT_ICON[Object.keys(CATS).find((k) => CATS[k] === l.topic)] ?? 'book');

function picture(l, large) {
  if (!l.pic) { const c = el('span', 'cover'); c.append(icon(iconOf(l))); return c; } // üretilen derslerin kapağı
  const i = el('img');
  i.alt = large ? pics[l.pic] ?? '' : '';
  i.loading = large ? 'eager' : 'lazy';
  i.decoding = 'async';
  i.width = large ? 1200 : 600; i.height = large ? 800 : 400;
  i.src = `img/${l.pic}${large ? '' : '-s'}.webp`;
  return i;
}

const levelText = (l) => LEVELS[levelOf(l.level)]?.name ?? '';

async function openLesson(l) {
  stopAll();
  const my = opening, root = $('lesson');
  lesson = null;
  root.replaceChildren(el('p', 'muted wait', 'Ders açılıyor…'));
  show('lesson', 'Okuma');
  try {
    const full = await fullLesson(l);
    if (my !== opening) return;
    lesson = full;
    renderLesson();
  } catch {
    if (my !== opening) return;
    const b = el('button', 'primary', 'Tekrar dene');
    b.onclick = () => openLesson(l);
    root.replaceChildren(el('p', 'wait', 'Ders açılamadı. İnternetini kontrol et.'), b);
  }
}

function lessonCard(l, cls = '') {
  const w = el('article', `tile ${cls}`), b = el('button'), ph = el('span', 'ph'), info = el('span', 'info'), n = doneCount(l);
  ph.append(picture(l, cls === 'big'));
  ph.classList.toggle('close', !!l.close);
  if (n) { const p = el('span', 'progress'); p.style.setProperty('--n', n); ph.append(p); }
  const name = el('strong', '', l.title), state = isComplete(l) ? 'Tamamlandı' : n ? `${n}/5 bölüm` : l.words ? `${l.words} kelime` : '';
  name.lang = 'en';
  info.append(el('span', 'eyebrow', l.topic), name, el('span', 'meta', [levelText(l), state].filter(Boolean).join(' · ')));
  b.append(ph, info);
  b.onclick = () => openLesson(l);
  w.append(b);
  if (!isReady(l.id)) {
    const d = face(el('button', 'del'), 'trash');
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
}

const PAGE = 24;
let shown = PAGE;
function choices(box, name, items, value, pick) {
  box.append(...items.map(([v, text, small]) => {
    const l = el('label'), i = el('input'), t = el('span', '', text);
    i.type = 'radio'; i.name = name; i.value = v; i.checked = String(v) === String(value);
    i.onchange = () => { pick(v); shown = PAGE; store.set('settings', settings); renderLibrary(); };
    if (small) t.append(el('small', '', small));
    l.append(i, t);
    return l;
  }));
}
choices($('fCat'), 'cat', [['', 'Hepsi'], ...CATEGORIES.map((c) => [c, c])], settings.cat, (v) => { settings.cat = v; });
choices($('fLevel'), 'level', [['', 'Hepsi'], ...Object.entries(LEVELS).map(([id, { name }]) => [id, name])], settings.level, (v) => { settings.level = v; });
const makeLevel = () => settings.level || settings.me;
$('makeLesson').onclick = () => { if (!needKey()) newLesson(settings.cat); };

async function renderLibrary() {
  show('library', 'Okuma');
  $('makeInfo').textContent = `Yapay zekâya yeni ders yazdır: ${settings.cat || 'sürpriz konu'}, ${LEVELS[makeLevel()].name} seviyesi.`;
  let all = [], problem = '';
  try { all = await readyLessons(); } catch { problem = 'Hazır dersler yüklenemedi. İnternetini kontrol et.'; }
  if ($('library').hidden) return;
  // Düzeyi bilinmeyen dersler (kendi metinlerin, ilk sürümden kalanlar) her seviyede görünür.
  const fits = (l) => (!settings.cat || l.topic === settings.cat) && (!settings.level || ['', settings.level].includes(levelOf(l.level)));
  const saved = myLessons(), have = new Set(saved.map((l) => l.id));
  const mine = saved.map(withMeta).filter(fits), fresh = all.filter((l) => !have.has(l.id) && fits(l));
  const root = $('shelves');
  root.replaceChildren();
  const shelf = (title, list, closed) => {
    if (!list.length) return;
    const grid = el('div', 'shelf');
    grid.append(...list.map((l) => lessonCard(l)));
    if (!closed) return root.append(el('h2', '', title), grid);
    const d = el('details');
    d.append(el('summary', '', title), grid);
    root.append(d);
  };
  if (problem) root.append(el('p', 'muted', problem));
  shelf('Devam edenler', mine.filter((l) => !isComplete(l)));
  shelf(`Yeni dersler (${fresh.length})`, fresh.slice(0, shown));
  if (fresh.length > shown) {
    const more = el('button', 'pill more', 'Daha fazla göster');
    more.onclick = () => { shown += PAGE; renderLibrary(); };
    root.append(more);
  }
  if (!fresh.length && !problem) root.append(el('p', 'muted', 'Bu seçimde okunmamış hazır ders kalmadı. Başka bir kategori veya seviye seçebilir ya da yeni bir ders yazdırabilirsin.'));
  const finished = mine.filter(isComplete);
  shelf(`Tamamladıklarım (${finished.length})`, finished, true);
}

async function newLesson(topic, ownText, level = makeLevel()) {
  $('topicDialog').close();
  stopAll();
  const root = $('lesson'), ctrl = abort = new AbortController();
  lesson = null;
  root.replaceChildren(el('p', 'muted wait', 'Yeni ders yazılıyor, birkaç saniye sürebilir…'));
  show('lesson', 'Okuma');
  try {
    // Aynı konu tekrar gelmesin: bu kategorideki hazır başlıklar ve daha önce üretilenler.
    const about = topic || CATEGORIES[Math.floor(Math.random() * CATEGORIES.length)];
    const known = (await readyLessons().catch(() => [])).filter((l) => l.topic === about);
    const recent = [...new Set([...store.get('titles', []).map((x) => x.t), ...known.map((l) => l.title)])];
    const ask = ownText ? `<text>\n${ownText}\n</text>`
      : `Topic: ${about}. Choose a different subject from all of these: ${recent.join('; ')}`;
    const out = await gemini({
      system: lessonPrompt(!!ownText, level), schema: LESSON_SCHEMA, models: LESSON_MODELS, signal: ctrl.signal,
      contents: [{ role: 'user', parts: [{ text: ask }] }],
    });
    if (ctrl.signal.aborted) return;
    if (ownText) out.article = splitParagraphs(ownText);
    if (!out.article?.length) throw new ApiError('Metin boş geldi.');
    store.set('titles', [{ t: out.title, at: Date.now() }, ...store.get('titles', []).filter((x) => x.t !== out.title)].slice(0, 80));
    const { category, ...rest } = out;
    lesson = { ...rest, id: `g-${Date.now()}`, topic: CATEGORIES.includes(about) ? about : category, level: ownText ? undefined : level, own: !!ownText, reads: {}, done: {} };
    saveLesson(lesson);
    renderLesson();
  } catch (e) {
    if (ctrl.signal.aborted) return;
    const b = el('button', 'primary', 'Tekrar dene');
    b.onclick = () => newLesson(topic, ownText, level);
    root.replaceChildren(el('p', 'wait', errorText(e)), b);
  }
}

let playing = null; // o an okunan metnin düğmesi
function listenButton(text, label = 'Dinle', cls = 'pill') {
  const b = face(el('button', cls), 'sound', label);
  if (!label) b.setAttribute('aria-label', `Dinle: ${text}`);
  b.onclick = async () => {
    if (rec) return;
    if (playing === b) return hush();
    playing = b;
    face(b, 'stop', label);
    await Promise.race([speak(text), new Promise((r) => { b.stopped = r; })]);
    face(b, 'sound', label);
    if (playing === b) playing = null;
  };
  return b;
}

const CLARITY = { clear: 'Net ve anlaşılır', mostly_clear: 'Genelde anlaşılır', needs_practice: 'Biraz daha çalış' };

function resultNode(r) {
  const d = el('div', 'result');
  d.append(el('p', `clarity ${r.level}`, CLARITY[r.level] ?? ''), el('p', 'muted', r.comment));
  for (const w of r.words) {
    const row = el('div', 'pair');
    row.append(el('span', 'right', w.word), ` ${w.ipa} `, listenButton(w.word, '', 'say'));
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
      face(mic, s === 'recording' ? 'stop' : 'mic', s === 'recording' ? 'Bitir' : l.reads[key] ? 'Tekrar oku' : label);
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
    if (needKey()) return;
    record(target);
  };
  tools.append(listenButton(text, listen), mic, note);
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
    const mark = (n) => n.replaceChildren(done ? icon('check') : String(i + 1));
    box.classList.toggle('done', done);
    chip.classList.toggle('done', done);
    mark(box.querySelector('.badge'));
    mark(chip.firstChild);
    chip.setAttribute('aria-label', `${st.title}${done ? ', tamamlandı' : ''}`);
    face(box.querySelector('.finish'), 'check', done ? 'Tamamlandı, geri al' : 'Bu bölümü tamamladım');
  });
  const all = isComplete(l);
  $('cheer').hidden = !all;
  if (justFinished && all) $('cheer').scrollIntoView({ block: 'center' });
}

function renderLesson(focus) {
  const l = lesson, root = $('lesson');
  show('lesson', 'Okuma');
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
    chip.append(el('span', 'n'), el('span', '', st.title));
    chip.onclick = () => box.scrollIntoView();
    strip.append(chip);
  });

  // Makale: tek parça metin, yanında görsel.
  const title = el('h1', 'headline', l.title); title.lang = 'en';
  const size = l.words ?? l.article.join(' ').split(/\s+/).length, fig = el('figure', 'figure');
  fig.append(picture(l, true));
  if (l.pic) fig.append(el('figcaption', '', 'Yapay zekâ ile üretilmiş görsel'));
  boxes.article.append(fig, el('p', 'eyebrow', l.topic), title,
    el('p', 'meta', [levelText(l), `${size} kelime`, `sesli okuma ${Math.max(1, Math.round(size / 110))} dk`].filter(Boolean).join(' · ')));
  const paras = l.article.map((text, i) => {
    const p = el('p', 'para'); p.lang = 'en';
    return { text, p, paint() {
      const r = [l.reads.all, l.reads[`p${i}`]].filter(Boolean).sort((a, b) => b.at - a.at)[0]; // son okuma geçerli
      const known = knownWords(text, l.vocabulary);
      p.replaceChildren(...markWords(text, r?.words.map((w) => w.word) ?? []).map((x, j) =>
        x.bad ? el('mark', '', x.t) : known[j].known ? el('b', '', x.t) : document.createTextNode(x.t)));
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
    const c = el('div', 'word'), top = el('div', 'head'), name = el('strong', '', v.word);
    name.lang = 'en';
    top.append(name, el('span', 'muted', `${v.ipa} ${v.pos}`), listenButton(v.word, '', 'say'));
    const def = el('p', '', v.definition), ex = el('p', 'example', v.example); def.lang = ex.lang = 'en';
    c.append(top, def, el('p', 'tr', v.tr), ex, readTools(`v${i}`, v.example, {
      onResult: () => { if (!l.done.vocabulary && l.vocabulary.every((_, j) => l.reads[`v${j}`])) setDone(l, 'vocabulary', true); },
    }));
    grid.append(c);
  });
  boxes.vocabulary.append(grid);

  for (const [id, sec] of Object.entries(SECTIONS)) {
    const ol = el('ol');
    ol.lang = 'en';
    l[id].forEach((q) => ol.append(el('li', '', q)));
    const b = face(el('button', 'primary'), 'mic', 'Konuşarak cevapla');
    b.onclick = () => {
      stopAll();
      const { title: name, article } = l;
      start('reading', `${sec.title}: ${name}`, { section: id, lessonId: l.id, lesson: { title: name, article, [id]: l[id] } });
    };
    boxes[id].append(ol, b);
  }

  const cheer = el('section', 'panel'); cheer.id = 'cheer';
  const have = new Set([l.id, ...myLessons().map((x) => x.id)]), rest = (ready ?? []).filter((r) => r.level === (levelOf(l.level) || makeLevel()) && !have.has(r.id));
  const next = rest.find((r) => r.topic === l.topic) ?? rest[0], all = el('button', 'pill', 'Bütün dersler');
  all.onclick = goBack;
  cheer.append(el('h2', '', 'Dersi tamamladın'), el('p', 'muted', 'Bu metin artık “Tamamladıklarım” bölümünde. Sırada bu var:'), ...(next ? [lessonCard(next, 'row')] : []), all);
  root.append(cheer, el('p', 'fine', 'Telaffuz değerlendirmesi yapay zekâ tahminidir, bazen yanılabilir.'));
  paintSteps();
  root.scrollTop = 0;
  if (focus) (isComplete(l) ? cheer : root.querySelector(`[data-step=${focus}]`)).scrollIntoView();
}

/* ---------- Eşitleme ---------- */

function queueSync(ms = 15000) {
  if (applying) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, ms);
}
// Hesapla her cihaza giden tercihler. at: son kaydedilme zamanı.
const prefs = () => Object.fromEntries(['at', 'me', 'liveVoice', 'rate', 'explain', 'handsfree', 'reply'].map((k) => [k, settings[k]]));

// Yapıştırılan metinler gönderilmez; hazır derslerin yalnızca ilerlemesi gönderilir.
function packState() {
  const lessons = {};
  for (const l of myLessons()) {
    if (l.own) continue;
    const { id, at, reads, done, doneAt } = l;
    lessons[id] = isReady(id) ? { id, at, reads, done, doneAt: doneAt ?? {} } : l;
  }
  const out = { v: 1, days: store.get('days', {}), deleted: store.get('deleted', {}), lessons, prefs: prefs() };
  for (const k of Object.keys(LIST_KEYS)) out[k] = store.get(k, []);
  return JSON.parse(JSON.stringify(out));
}

function applyState(state) {
  if (canonical(mergeState(packState(), EMPTY)) === canonical(state)) return;
  if (state.prefs.at > settings.at) {
    const old = settings.me;
    Object.assign(settings, state.prefs);
    if (settings.me !== old) pickLevel(settings.me);
    store.set('settings', settings);
  }
  const list = myLessons().filter((l) => l.own);
  for (const l of Object.values(state.lessons)) {
    if (!isReady(l.id)) { list.push(l); continue; }
    const m = meta(l.id); // daha yeni sürümün dersi olabilir: burada atla, bulutta kalır
    if (m) list.push(slim({ ...m, ...l }));
  }
  applying = true;
  try {
    for (const k of ['days', 'deleted', ...Object.keys(LIST_KEYS)]) store.set(k, state[k]);
    store.set('lessons', list.sort((a, b) => b.at - a.at));
  } finally { applying = false; }
  const open = lesson && list.find((l) => l.id === lesson.id);
  if (open) {
    const { at, reads, done, doneAt } = open;
    Object.assign(lesson, { at, reads, done, doneAt });
    if (!$('lesson').hidden) paintSteps();
  }
  if (!$('home').hidden) renderHome();
  if (!$('library').hidden) renderLibrary();
}

// Ortak anahtarı alır; değiştiyse true. Yönetici henüz eklemediyse eskisi kalır.
async function refreshKey() {
  const key = await cloud.sharedKey();
  if (!key || key === settings.key) return false;
  setKey(key);
  return true;
}
function setKey(key) {
  settings.key = key;
  delete settings.oldKey;
  store.set('settings', settings);
  if (live) live.usable = false;
  liveAfter = liveFails = 0;
  if (!$('home').hidden) renderHome();
}

async function syncNow() {
  if (syncing) { again = true; return; }
  clearTimeout(syncTimer);
  syncTimer = 0;
  syncing = true;
  const info = $('syncInfo');
  try {
    if (Date.now() - keyAt > 3600000) { await refreshKey(); keyAt = Date.now(); }
    await readyLessons();
    await syncOnce({ load: () => cloud.loadRecords(me.slug), save: (state, tag) => cloud.saveRecords(me.slug, state, tag), read: packState, write: applyState });
    syncedAt = new Date();
    info.replaceChildren();
  } catch (e) {
    const known = e instanceof SyncError || e instanceof cloud.CloudError;
    info.replaceChildren(known ? e.message : 'Kayıtların eşitlenemedi. İnternet gelince yeniden denenecek.');
    info.classList.toggle('warn', known);
    if (e.code === 'SESSION') {
      const b = el('button', 'link', 'Giriş yap');
      b.onclick = signOut;
      info.append(' ', b);
    }
    if (barred = e.code === 'PERMISSION_DENIED') setKey('');
  } finally {
    syncing = false;
    if (again) { again = false; queueSync(1000); }
  }
}
// Uygulamaya dönünce öbür cihazın değişikliklerini al, çıkarken bekleyenleri gönder.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && !rec) {
    releaseMic();
    if (live) live.usable = false; // telefon arka planda bağlantıyı koparır; dönünce yenisi açılsın
  }
  if (!document.hidden || syncTimer) syncNow();
});
window.addEventListener('online', () => syncNow());

/* ---------- Ana sayfa ve ayarlar ---------- */

function renderHome() {
  show('home');
  $('today').textContent = new Date().toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' });
  $('setup').hidden = !!settings.key || barred;
  $('setupTitle').textContent = me.owner ? 'Son adım: Gemini anahtarını ekle' : 'Sohbet henüz açılmadı';
  $('setupText').textContent = me.owner ? 'Bir kez ekle, davet ettiğin herkes kullansın. Google AI Studio’dan kredi kartı eklemeden ücretsiz alınır.' : 'Seni davet eden kişi Gemini anahtarını ekleyince açılır. Okuma metinleri şimdiden hazır.';
  $('setupBtn').hidden = !me.owner;
  const days = sumDays(store.get('days', {}));
  const total = Object.values(days).reduce((a, b) => a + b, 0);
  const stat = (n, t) => { const d = el('div'); d.append(el('dt', '', t), el('dd', '', n)); return d; };
  $('stats').replaceChildren(stat(streak(Object.keys(days)), 'gün seri'), stat(Math.round((days[dayKey()] ?? 0) / 60), 'dk bugün'),
    stat(Math.round(total / 60), 'dk toplam'), stat(myLessons().filter(isComplete).length, 'ders bitti'));
  const go = (b, on, name, kicker, title) => {
    b.hidden = !on;
    if (!on) return;
    const t = el('span');
    t.append(el('small', '', kicker), el('strong', '', title));
    b.replaceChildren(icon(name), t);
  };
  const cur = store.get('current', null), last = myLessons().find((l) => !isComplete(l));
  go($('resume'), cur, 'play', 'Yarım kalan sohbet', cur?.topic);
  go($('resumeLesson'), last, 'book', `Yarım kalan ders · ${last && doneCount(last)}/5 bölüm`, last?.title);
  const words = store.get('words', []);
  $('wordbook').hidden = !words.length;
  $('wordbookList').replaceChildren(...words.slice(0, 20).map(({ w }) => listenButton(w, w)));
  const list = store.get('mistakes', []);
  $('notebook').hidden = !list.length;
  $('notebookList').replaceChildren(...list.slice(0, 15).map(pair));
  renderPicks();
}

// Bugünün okumaları: seçili seviyede, başlanmamış, her gün değişen dört ders.
async function renderPicks() {
  const all = await readyLessons().catch(() => []);
  if ($('home').hidden) return;
  const have = new Set(myLessons().map((l) => l.id));
  const list = dailyPick(all.filter((l) => l.level === makeLevel() && !have.has(l.id)), 4, dayKey());
  $('picks').hidden = !list.length;
  $('pickList').replaceChildren(...list.map((l, i) => lessonCard(l, i ? 'row' : 'big')));
}

// Sohbet için ortak anahtar şart; yoksa yöneticiyi ayarlara, üyeyi açıklamaya götürür.
function needKey() {
  if (settings.key) return false;
  if (me.owner) openSettings(); else { stopAll(); lesson = null; renderHome(); }
  return true;
}

const openLibrary = () => { stopAll(); lesson = null; renderLibrary(); };

for (const [id, m] of Object.entries(MODES)) {
  const choose = () => {
    if (needKey()) return;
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
  if (id === 'reading') { $('ownLesson').onclick = choose; continue; }
  const b = el('button', 'mode'), t = el('span');
  t.append(el('strong', '', m.title), el('small', '', m.desc));
  b.append(icon(m.icon), t);
  b.onclick = choose;
  $('modes').append(b);
}

function fillVoices() {
  const list = voices();
  $('voice').replaceChildren(...(list.length ? list.map((v) => new Option(v.name, v.voiceURI)) : [new Option('İngilizce ses bulunamadı, Edge veya Chrome ile aç', '')]));
  $('voice').value = list.some((v) => v.voiceURI === settings.voice) ? settings.voice : (list[0]?.voiceURI ?? '');
}
const showRate = () => { $('rateVal').textContent = `${Number($('rate').value).toFixed(2).replace('.', ',')}×`; };

$('myLevel').append(...Object.entries(LEVELS).map(([id, v]) => new Option(`${v.name} · ${v.tag}`, id)));
function openSettings() {
  stopRecording(true);
  hush();
  if (state === 'speaking') setState('idle');
  $('myFace').replaceChildren(avatar(me.name));
  $('myName').textContent = me.name;
  $('myRole').textContent = me.owner ? 'Yönetici' : '';
  $('myLevel').value = settings.me;
  $('settingsError').textContent = $('passInfo').textContent = $('passOld').value = $('passNew').value = '';
  $('ownerBox').hidden = !me.owner;
  $('key').value = settings.key || settings.oldKey || '';
  $('inviteBox').replaceChildren();
  $('syncTime').textContent = syncedAt ? `Son eşitleme ${syncedAt.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}.` : '';
  if (me.owner) paintMembers();
  $('rate').value = settings.rate;
  $('handsfree').checked = settings.handsfree;
  $('explain').value = settings.explain;
  $('liveVoice').value = settings.liveVoice;
  $('reply').value = settings.reply;
  const lag = store.get('lag', []);
  $('replyInfo').textContent = [lag.length && `Son canlı cevaplar ortalama ${(lag.reduce((a, b) => a + b, 0) / lag.length / 1000).toFixed(1).replace('.', ',')} saniyede başladı.`,
    liveProblem && `Son canlı bağlantı sorunu: ${liveProblem.replace(/\.$/, '')}.`].filter(Boolean).join(' ');
  fillVoices(); showRate();
  $('settings').showModal();
}
$('saveSettings').onclick = async () => {
  const problem = (t) => { $('settingsError').textContent = t; $('settingsError').scrollIntoView({ block: 'center' }); };
  const key = $('key').value.trim(), old = canonical(prefs());
  if (me.owner && key && key !== settings.key) {
    if (!/^[\w.-]{30,}$/.test(key)) return problem('Bu bir Gemini anahtarına benzemiyor. AI Studio’daki anahtarın tamamını yapıştır.');
    $('saveSettings').disabled = true;
    try { await cloud.shareKey(key); } catch (e) { return problem(errorText(e)); } finally { $('saveSettings').disabled = false; }
    setKey(key);
  }
  if (settings.me !== $('myLevel').value) pickLevel(settings.me = $('myLevel').value);
  Object.assign(settings, {
    voice: $('voice').value, liveVoice: $('liveVoice').value, rate: Number($('rate').value),
    handsfree: $('handsfree').checked, explain: $('explain').value, reply: $('reply').value,
  });
  if (canonical(prefs()) !== old) settings.at = Date.now();
  store.set('settings', settings);
  $('settings').close();
  if (live) live.usable = false; // sonraki turda yeni ayarlarla bağlan
  liveAfter = liveFails = 0;
  if (!settings.handsfree) releaseMic();
  if (!$('home').hidden) renderHome(); else if (!$('library').hidden) renderLibrary();
  syncNow();
};
$('settings').onclose = () => { hush(); if (state === 'speaking') setState('idle'); };
// Seviye değişince kitaplık da o seviyeyi gösterir.
function pickLevel(id) {
  settings.level = id;
  document.querySelector(`[name=level][value="${id}"]`).checked = true;
}
$('me').replaceChildren(avatar(me.name));
$('me').setAttribute('aria-label', `Hesap: ${me.name}`);

$('logout').onclick = async () => {
  $('logout').disabled = true;
  $('logout').textContent = 'Bir saniye…';
  await Promise.race([syncNow(), new Promise((r) => { setTimeout(r, 4000); })]); // son değişiklikler gitsin
  signOut();
};
$('passGo').onclick = async () => {
  const say = (t, bad = true) => { $('passInfo').textContent = t; $('passInfo').classList.toggle('warn', bad); };
  if ($('passNew').value.length < 6) return say('Yeni şifre en az 6 karakter olsun.');
  $('passGo').disabled = true;
  try {
    await newPassword($('passOld').value, $('passNew').value);
    $('passOld').value = $('passNew').value = '';
    say('Şifren değişti. Öbür cihazlarında yeni şifreyle giriş yap.', false);
  } catch (e) { say(e.code === 'INVALID_LOGIN_CREDENTIALS' ? 'Şimdiki şifre yanlış.' : errorText(e)); } finally { $('passGo').disabled = false; }
};

/* Yönetici: davet ve üyeler */
$('invite').onclick = async () => {
  $('invite').disabled = true;
  try {
    const url = `${location.origin}${location.pathname}#davet=${await cloud.invite()}`;
    const share = navigator.share && matchMedia('(pointer: coarse)').matches;
    const row = el('div'), link = el('input'), b = el('button', 'pill', share ? 'Paylaş' : 'Kopyala');
    link.value = url;
    link.readOnly = true;
    link.setAttribute('aria-label', 'Davet bağlantısı');
    b.type = 'button';
    b.onclick = async () => {
      try {
        if (share) await navigator.share({ title: 'Talk2Me', text: 'Talk2Me ile İngilizce pratik yapmaya davetlisin.', url });
        else { await navigator.clipboard.writeText(url); b.textContent = 'Kopyalandı'; }
      } catch { link.select(); }
    };
    row.append(link, b);
    $('inviteBox').replaceChildren(row, el('p', 'muted', 'Tek kişiliktir, 7 gün geçerlidir. Açan kişi kullanıcı adı ve şifre seçip hemen başlar.'));
  } catch (e) { $('inviteBox').replaceChildren(el('p', 'warn', errorText(e))); } finally { $('invite').disabled = false; }
};
async function paintMembers() {
  let list;
  try { list = await cloud.members(); } catch (e) { return $('members').replaceChildren(el('p', 'muted', errorText(e))); }
  $('members').replaceChildren(...(list.length > 1 ? list : []).map((m) => {
    const row = el('div'), b = el('button', 'link', 'Çıkar');
    row.append(el('span', '', m.slug === me.slug ? `${m.name} (sen)` : m.name));
    if (m.slug === me.slug) return row;
    b.type = 'button';
    b.onclick = async () => {
      if (!confirm(`“${m.name}” çıkarılsın mı? Sohbet edemez ve kayıtlarına ulaşamaz. Anahtar cihazında kalmış olabilir; tamamen kapatmak için ortak anahtarı da yenile.`)) return;
      b.disabled = true;
      await cloud.removeMember(m.slug).catch((e) => alert(errorText(e)));
      paintMembers();
    };
    row.append(b);
    return row;
  }));
  if (list.length > 1) $('members').append(el('p', 'muted', 'Şifresini unutan olursa: Firebase konsolunda Authentication > Users’tan hesabını sil, yeni davet gönder. Aynı kullanıcı adını açınca kayıtları geri gelir.'));
}
$('rate').oninput = showRate;
$('testVoice').onclick = () => speak("Hey! So, what have you been up to lately?", { voice: $('voice').value, rate: Number($('rate').value) });
if (synth) synth.onvoiceschanged = () => { if ($('settings').open) fillVoices(); };

function applyText() {
  document.body.classList.toggle('hide-text', !settings.showText);
  face($('toggleText'), settings.showText ? 'eye' : 'eyeoff', settings.showText ? 'Yazı açık' : 'Yazı kapalı');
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
$('brand').onclick = leave;
$('navRead').onclick = $('allLessons').onclick = openLibrary;
$('resumeLesson').onclick = () => { const l = myLessons().find((x) => !isComplete(x)); if (l) openLesson(l); };
$('resume').onclick = async () => {
  if (needKey()) return;
  const s = store.get('current', null), id = s?.lessonId;
  if (!s) return;
  stopAll();
  if (liveOn()) wakeAudio();
  const my = opening;
  const saved = id && (isReady(id) || myLessons().some((l) => l.id === id));
  const l = saved ? await fullLesson({ id, reads: {}, done: {} }).catch(() => null) : null;
  if (my !== opening) return;
  lesson = l;
  session = s;
  openChat();
};
$('mic').onclick = () => {
  if (state === 'recording') return stopRecording();
  if (liveOn()) wakeAudio();
  startRecording();
};
$('cancel').onclick = () => stopRecording(true);
$('hint').onclick = hint;
$('finish').onclick = finish;
$('replay').onclick = () => {
  hush();
  const m = session.messages.findLast((x) => x.role === 'model');
  if (!m) return;
  if (clip?.m !== m) return sayReply(m.text);
  wakeAudio();
  sound = player();
  sound.push(joinPcm(clip.pcm));
  sound.end();
  afterSpeech(sound.done);
};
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
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {}); // desteklenmezse uygulama çevrimiçi çalışır
