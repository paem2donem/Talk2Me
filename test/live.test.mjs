import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openLive, setupMessage } from '../public/live.js';
import { livePrompt, checkPrompt, CUE_CARDS, wavFile, joinPcm, base64 } from '../public/logic.js';

const until = async (f) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => { setTimeout(r, 5); }); assert.ok(f(), 'zaman aşımı'); };
const opts = { key: 'a b', system: 'S', voice: 'Kore' };

// Sahte soket: answer(kurulum) → 'ok' ya da kapanış kodu.
function fakeSockets(answer) {
  const all = [];
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; this.sent = []; all.push(this); setTimeout(() => this.onopen?.()); }
    send(x) {
      const m = JSON.parse(x);
      this.sent.push(m);
      if (!m.setup) return;
      const a = answer(m.setup);
      setTimeout(() => (a === 'ok' ? this.get({ setupComplete: {} }) : this.onclose?.({ code: a.code ?? a, reason: a.reason ?? 'ret' })));
    }
    get(m) { this.onmessage?.({ data: new TextEncoder().encode(JSON.stringify(m)).buffer }); }
    close(code) { this.closed = code ?? true; }
  };
  return all;
}
function listen() {
  const got = [];
  const on = Object.fromEntries(['heard', 'text', 'audio', 'done', 'close'].map((k) => [k, (x) => got.push(k === 'audio' ? [k, x.length] : k === 'close' ? [k, x.code] : x === undefined ? [k] : [k, x])]));
  return { got, on };
}
const sound = { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: base64(new Uint8Array(new Int16Array([1, 2, 3]).buffer)) } }] } };

test('bağlantı hazır olmadan söylenenler sırayla gider', async () => {
  const socks = fakeSockets(() => 'ok'), { got, on } = listen();
  const c = openLive({ ...opts, on });
  c.begin(); c.audio(new Int16Array([5, 6])); c.end();
  await until(() => socks[0].sent.length === 4);
  const [s] = socks;
  assert.match(s.url, /\?key=a%20b$/);
  assert.deepEqual(s.sent.map((m) => Object.keys(m.realtimeInput ?? m)[0]), ['setup', 'activityStart', 'audio', 'activityEnd']);
  assert.deepEqual([...new Int16Array(new Uint8Array(Buffer.from(s.sent[2].realtimeInput.audio.data, 'base64')).buffer)], [5, 6]);
  s.get({ serverContent: { inputTranscription: { text: 'hi' } } });
  s.get({ serverContent: { ...sound, outputTranscription: { text: 'Hey' } } });
  s.get({ serverContent: { generationComplete: true } });
  assert.deepEqual(got, [['heard', 'hi'], ['text', 'Hey'], ['audio', 3], ['done']]);
  c.close();
  assert.equal(s.closed, 1000);
  assert.equal(got.length, 4); // kendi kapattığımız bağlantı hata sayılmaz
});

test('araya girilince eski cevabın kalıntısı yok sayılır', async () => {
  const socks = fakeSockets(() => 'ok'), { got, on } = listen();
  const c = openLive({ ...opts, on });
  c.begin(); c.end();
  await until(() => socks[0].sent.length === 3);
  const [s] = socks;
  s.get({ serverContent: sound });
  c.begin();
  s.get({ serverContent: { ...sound, outputTranscription: { text: 'eski' } } });
  s.get({ serverContent: { interrupted: true } });
  s.get({ serverContent: { turnComplete: true } });
  c.end();
  s.get({ serverContent: { outputTranscription: { text: 'yeni' } } });
  assert.deepEqual(got, [['audio', 3], ['text', 'yeni']]);
  // Yazılı sözle araya girme
  c.text('dur');
  s.get({ serverContent: { outputTranscription: { text: 'eski' } } });
  s.get({ serverContent: { interrupted: true } });
  s.get({ serverContent: { turnComplete: true } });
  s.get({ serverContent: { outputTranscription: { text: 'yeni' } } });
  assert.deepEqual(got.slice(2), [['text', 'yeni']]);
  c.close();
});

test('ayar ya da model reddedilirse sıradaki denenir, hepsi olmazsa bildirilir', async () => {
  const kind = (s) => `${s.model}${s.generationConfig.speechConfig ? '' : ' yalın'}`;
  let tried = [];
  fakeSockets((s) => { tried.push(kind(s)); return 1011; });
  const a = listen();
  openLive({ ...opts, on: a.on });
  await until(() => a.got.length);
  assert.deepEqual(tried, ['models/gemini-live-1', 'models/gemini-4-live']); // kota modele aittir, aynı modeli yalın deneme
  assert.deepEqual(a.got, [['close', 1011]]);
  tried = [];
  fakeSockets((s) => { tried.push(kind(s)); return { code: 1007, reason: 'API key not valid. Please pass a valid API key.' }; });
  const k = listen();
  openLive({ ...opts, on: k.on });
  await until(() => k.got.length);
  assert.deepEqual(tried, ['models/gemini-live-1']); // geçersiz anahtarda bir deneme yeter
  tried = [];
  const socks = fakeSockets((s) => { tried.push(kind(s)); return s.generationConfig.speechConfig ? 1007 : 'ok'; });
  const b = listen(), c = openLive({ ...opts, on: b.on });
  c.text('x');
  await until(() => socks[1]?.sent.length === 2);
  assert.deepEqual(tried, ['models/gemini-live-1', 'models/gemini-live-1 yalın']);
  assert.equal(socks[1].sent[1].clientContent.turns[0].parts[0].text, 'x');
  socks[1].get({ goAway: { timeLeft: '5s' } });
  assert.equal(c.usable, false);
  c.close();
});

test('kota sohbetin ortasında dolarsa öbür model hemen denenir', async () => {
  const tried = [], closes = [];
  let answer = 'ok';
  const socks = fakeSockets((s) => { tried.push(s.model.slice(7)); return answer; });
  const open = async () => { const n = socks.length; openLive({ ...opts, on: { ...listen().on, close: (e) => closes.push([e.code, !!e.again]) } }); await until(() => socks[n]?.sent.length); await new Promise((r) => { setTimeout(r, 20); }); };
  await open();
  socks[0].onclose({ code: 1006, reason: '' }); // internet koptu: modelle ilgisi yok
  await open();
  socks[1].onclose({ code: 1011, reason: 'You exceeded your current quota, please check your plan and billing details.' });
  await open();
  socks[2].onclose({ code: 1011, reason: 'You exceeded your current quota' }); // ikisi de doldu
  answer = 1011;
  await open();
  assert.deepEqual(tried, ['gemini-live-1', 'gemini-live-1', 'gemini-4-live', 'gemini-4-live']);
  assert.deepEqual(closes, [[1006, false], [1011, true], [1011, false], [1011, false]]);
  answer = 'ok';
  await open();
  assert.equal(tried.at(-1), 'gemini-live-1', 'sonra yeniden baştan');
  socks.at(-1).onclose({ code: 1008, reason: 'API key expired' });
  assert.deepEqual(closes.at(-1), [1008, false]);
});

test('kurulum iletisi', () => {
  const s = setupMessage({ model: 'm' }, opts).setup;
  assert.equal(s.model, 'models/m');
  assert.deepEqual(s.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(s.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
  assert.equal(s.realtimeInputConfig.automaticActivityDetection.disabled, true);
});

test('canlı talimat: seviye, hız, kart ve önceki konuşma', () => {
  const base = { mode: 'ielts', topic: 'Tam sınav', level: 'A2', card: CUE_CARDS[1] };
  const p = livePrompt({ ...base, rate: 0.85 });
  assert.ok(p.includes(CUE_CARDS[1]) && /A1-A2/.test(p) && /Speak slowly/.test(p));
  assert.doesNotMatch(p, /SO FAR|"reply"|"card"/);
  const q = livePrompt({ ...base, messages: [{ role: 'model', text: 'Hi!' }, { role: 'user', text: '' }, { role: 'user', text: 'Hello' }] });
  assert.ok(q.endsWith('YOU: Hi!\nUSER: Hello'));
  assert.match(checkPrompt({ mode: 'delegation', level: 'C1', explain: 'tr' }), /politeness and formality[^]*in Turkish/);
  assert.equal(new Set(CUE_CARDS).size, CUE_CARDS.length);
});

test('wav ve parça birleştirme', () => {
  const pcm = joinPcm([new Int16Array([1, -2]), new Int16Array([300])]), w = wavFile(pcm, 16000);
  assert.deepEqual([...pcm], [1, -2, 300]);
  assert.equal(Buffer.from(w.subarray(0, 4)).toString(), 'RIFF');
  assert.deepEqual([...new Int16Array(w.buffer, 44)], [1, -2, 300]);
});

test('mikrofon sesi her cihaz hızında 16 kHz olur', () => {
  for (const rate of [48000, 44100, 24000, 16000, 8000]) {
    const got = [];
    let Mic;
    const Base = class { constructor() { this.port = { postMessage: (x) => got.push(x) }; } };
    new Function('sampleRate', 'AudioWorkletProcessor', 'registerProcessor', readFileSync(new URL('../public/mic.js', import.meta.url), 'utf8'))(rate, Base, (_, c) => { Mic = c; });
    const mic = new Mic();
    for (let at = 0; at < rate; at += 128) mic.process([[Float32Array.from({ length: Math.min(128, rate - at) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * (at + i)) / rate))]]);
    mic.port.onmessage();
    assert.equal(got.pop(), null);
    const pcm = joinPcm(got);
    assert.equal(pcm.length, 16000, `${rate}`);
    // Beklenen sinüsle farkın gücü: sinyalin yüzde birinden az olmalı.
    const shift = (0.5 / 16000) - (0.5 / rate);
    const err = pcm.reduce((s, v, i) => s + (v / 32767 - 0.5 * Math.sin(2 * Math.PI * 440 * (i / 16000 + shift))) ** 2, 0) / pcm.length;
    assert.ok(err < 0.125 * 0.01, `${rate}: ${err}`);
    assert.equal(mic.process([[]]), false);
  }
});
