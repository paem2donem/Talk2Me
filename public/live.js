// Canlı sohbet: ses, kullanıcı konuşurken Google Live API'ye akar; bot doğrudan sesle cevap verir.
// Bağlantı kurulamazsa app.js aynı turu normal istekle sürdürür.
import { base64 } from './logic.js';

const HOST = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
// Sırayla denenir; çalışan ayar sonraki bağlantılarda ilk denenir. bare: isteğe bağlı ayarlar olmadan.
const PLANS = [{ model: 'gemini-live-1' }, { model: 'gemini-live-1', bare: true }, { model: 'gemini-4-live' }];
const OUT_RATE = 24000;
let plan = 0;

export const liveSupported = 'WebSocket' in globalThis && 'AudioWorkletNode' in globalThis;

/* ---------- Ses ---------- */

let input = null, output = null, worklet = null;
export const micContext = () => input;

// Bir dokunuşun içinde çağrılmalı: telefonlar sesi yalnızca o zaman açar.
export function wakeAudio() {
  if (!liveSupported) return;
  if (!output) {
    // Parçalar arasında çıtırtı olmasın diye çıkış da 24 kHz; desteklenmezse tarayıcının kendi hızı.
    try { output = new AudioContext({ sampleRate: OUT_RATE }); } catch { output = new AudioContext(); }
  }
  input ??= new AudioContext();
  worklet ??= input.audioWorklet.addModule('mic.js').catch((e) => { worklet = null; throw e; });
  worklet.catch(() => {});
  if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; // iPhone sessizdeyken de duyulsun
  for (const c of [input, output]) if (c.state !== 'running') c.resume().catch(() => {});
}
export function restAudio() { if (navigator.audioSession) navigator.audioSession.type = 'auto'; }

// source'u dinler, her parçayı onChunk'a verir. finish(): kalan parçayı da alıp bitirir.
export async function tapMic(source, onChunk) {
  await worklet;
  const node = new AudioWorkletNode(input, 'mic');
  let last;
  const flushed = new Promise((r) => { last = r; });
  node.port.onmessage = (e) => { if (e.data) onChunk(e.data); else { node.disconnect(); last(); } };
  // 16 kHz'e inerken "s", "ş" gibi tiz sesler bozulmasın diye 7 kHz üstünü kes (4. derece Butterworth).
  const [a, b] = [-5.33, 2.32].map((Q) => new BiquadFilterNode(input, { type: 'lowpass', frequency: 7000, Q }));
  source.connect(a).connect(b).connect(node);
  node.connect(input.destination); // sessizdir; yalnızca düğümün çalışmasını sağlar
  return { finish() { node.port.postMessage('end'); setTimeout(last, 150); return flushed; } };
}

// Gelen ses parçalarını ara vermeden çalar. done: sonuna kadar çalındıysa true, kesildiyse false.
export function player() {
  const nodes = new Set();
  let next = 0, ended = false, over = false, resolve;
  const done = new Promise((r) => { resolve = r; });
  const finish = (whole) => { over = true; resolve(whole); };
  const check = () => { if (ended && !nodes.size) finish(true); };
  const left = () => (next - output.currentTime) * 1000;
  const guard = () => { if (over) return; if (left() < -1000) finish(true); else setTimeout(guard, Math.max(left(), 0) + 1200); }; // onended gelmezse kilitlenme
  return {
    done,
    push(pcm, rate = OUT_RATE) {
      if (over || !pcm.length) return;
      const buf = output.createBuffer(1, pcm.length, rate), n = output.createBufferSource();
      buf.getChannelData(0).set(Float32Array.from(pcm, (v) => v / 32768));
      n.buffer = buf;
      n.connect(output.destination);
      if (next < output.currentTime + 0.01) next = output.currentTime + 0.06; // ilk parça ya da ağ takıldı: az pay bırak
      n.start(next);
      next += buf.duration;
      nodes.add(n);
      n.onended = () => { nodes.delete(n); check(); };
    },
    end() {
      if (ended) return;
      ended = true;
      check();
      guard();
    },
    stop() {
      ended = true;
      for (const n of nodes) { n.onended = null; try { n.stop(); } catch {} }
      nodes.clear();
      finish(false);
    },
  };
}

/* ---------- Bağlantı ---------- */

export class LiveError extends Error {
  constructor(code, reason) { super([code || '', reason].filter(Boolean).join(' · ')); this.code = code; }
}

// Günlük kota doldu ya da bu modelde sorun var; öbür modelin kotası ayrıdır.
const modelDown = (e) => /quota|exhausted|billing/i.test(e.message) || ([1008, 1011].includes(e.code) && !/api key/i.test(e.message));

export const setupMessage = ({ model, bare }, { system, voice }) => ({ setup: {
  model: `models/${model}`,
  generationConfig: {
    responseModalities: ['AUDIO'],
    ...(!bare && { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } }, languageCode: 'en-US' } }),
  },
  systemInstruction: { parts: [{ text: system }] },
  inputAudioTranscription: {}, outputAudioTranscription: {},
  realtimeInputConfig: { automaticActivityDetection: { disabled: true } }, // sözün başını ve sonunu uygulama bildirir
  ...(!bare && { contextWindowCompression: { slidingWindow: {} } }), // 15 dakikadan uzun sohbet
} });

const parse = (data) => { try { return JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data)); } catch { return {}; } };

function connect(p, opts, isClosed) {
  return new Promise((ok, fail) => {
    const ws = new WebSocket(`${HOST}?key=${encodeURIComponent(opts.key)}`);
    ws.binaryType = 'arraybuffer'; // sıra bozulmasın diye çerçeveler beklemeden çözülür
    const end = (e) => {
      clearTimeout(timer);
      ws.onopen = ws.onmessage = ws.onclose = null;
      if (!e && !isClosed()) return ok(ws);
      ws.close();
      fail(e ?? new LiveError(1000, 'kapatıldı'));
    };
    const timer = setTimeout(() => end(new LiveError(0, 'bağlantı zaman aşımı')), 4000);
    ws.onopen = () => ws.send(JSON.stringify(setupMessage(p, opts)));
    ws.onmessage = (e) => { if (parse(e.data).setupComplete) end(); };
    ws.onclose = (e) => end(new LiveError(e.code, e.reason));
  });
}

// on: heard(yazı) kullanıcının sözü, text(yazı) ve audio(pcm, hız) botun cevabı, done() cevap bitti, close(hata).
// Bağlantı hazır olmadan gönderilenler sıraya girer; kullanıcı beklemez.
export function openLive(opts) {
  const { on } = opts;
  let ws = null, closed = false, queue = [], talking = false, busy = false, mutedUntil = 0, cut = false;
  const send = (m) => { if (closed) return; if (ws) ws.send(JSON.stringify(m)); else queue.push(m); };
  const shut = (e) => { if (closed) return; closed = true; ws = null; on.close(e); };

  function receive(m) {
    const c = m.serverContent;
    if (m.goAway) live.usable = false; // sunucu yakında kapatacak: sonraki turda yeniden bağlan
    if (!c) return;
    if (c.inputTranscription?.text) on.heard(c.inputTranscription.text);
    if (c.interrupted) { mutedUntil = 0; cut = true; } // ardından gelen turnComplete kesilen cevabındır
    // Kullanıcı konuşurken gelen içerik, yarıda kesilen cevabın kalıntısıdır.
    else if (!talking && Date.now() >= mutedUntil) {
      if (c.outputTranscription?.text) on.text(c.outputTranscription.text);
      for (const { inlineData: d } of c.modelTurn?.parts ?? []) {
        if (d?.data) on.audio(new Int16Array(Uint8Array.from(atob(d.data), (x) => x.charCodeAt(0)).buffer), Number(d.mimeType?.match(/rate=(\d+)/)?.[1]) || OUT_RATE);
      }
      if (c.generationComplete || (c.turnComplete && !cut)) on.done();
    }
    if (c.turnComplete) { busy = cut = false; mutedUntil = 0; }
  }

  (async () => {
    let last;
    for (let i = plan; !ws && !closed && i < PLANS.length; i++) {
      try { ws = await connect(PLANS[i], opts, () => closed); plan = i; } catch (e) {
        last = e;
        if (!e.code || /api key/i.test(e.message)) break; // zaman aşımı ya da geçersiz anahtar: başka ayar denemek yalnızca bekletir
        if (e.code !== 1007 && PLANS[i + 1]?.model === PLANS[i].model) i++; // sorun ayarda değil, öbür modele geç
      }
    }
    if (closed) return ws?.close();
    if (!ws) { plan = 0; return shut(last); }
    const open = ws;
    open.onmessage = (e) => { if (!closed) receive(parse(e.data)); };
    open.onclose = (e) => {
      const err = new LiveError(e.code, e.reason);
      // Ayar reddedildiyse sıradaki ayarla, modelin kotası dolduysa öbür modelle hemen devam.
      const next = e.code === 1007 ? plan + 1 : modelDown(err) ? PLANS.findIndex((p) => p.model !== PLANS[0].model) : 0;
      if (next > plan && next < PLANS.length) { plan = next; err.again = true; }
      shut(err);
    };
    for (const m of queue) open.send(JSON.stringify(m));
    queue = [];
  })();

  const live = {
    usable: true,
    begin() { talking = true; send({ realtimeInput: { activityStart: {} } }); },
    audio(pcm) { send({ realtimeInput: { audio: { data: base64(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)), mimeType: 'audio/pcm;rate=16000' } } }); },
    end() { talking = false; busy = true; send({ realtimeInput: { activityEnd: {} } }); },
    text(text) {
      if (busy) mutedUntil = Date.now() + 700; // yarıda kesilen cevabın yoldaki parçaları
      busy = true;
      send({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true } });
    },
    close() { live.usable = false; if (closed) return; closed = true; ws?.close(1000); ws = null; queue = []; },
  };
  return live;
}
