// Tarayıcıya bağlı olmayan saf mantık: senaryolar, promptlar, ayrıştırma.

// Sıra önemlidir: ilk model dolu veya yoğunsa sıradakine geçilir. 3.8 "minimal" düşünmeyi desteklemez.
const LITE = { id: 'gemini-3.5-flash-lite', thinking: 'minimal' };
const MID = { id: 'gemini-3.6-flash', thinking: 'minimal' };
const SMART = { id: 'gemini-3.8-flash', thinking: 'low' };
export const FAST_MODELS = [LITE, MID, SMART];
export const SMART_MODELS = [SMART, MID, LITE];

export const MODES = {
  tech: {
    icon: '🛠️', title: 'Teknik sohbet', desc: 'Yazılım, yapay zekâ, donanım, bilim',
    topics: ['Sürpriz konu', 'Yapay zekâ', 'Yazılım geliştirme', 'Siber güvenlik', 'Donanım ve robotik', 'Uzay ve havacılık', 'Enerji ve otomobil'],
    prompt: `You are a curious, funny, tech-savvy American friend chatting about technology. Have real opinions, share a surprising fact now and then, and politely disagree sometimes so the user has to defend a view. Get them to explain how things work in their own words.`,
  },
  daily: {
    icon: '☕', title: 'Günlük sohbet', desc: 'Hayattan, rahat muhabbet',
    topics: ['Sürpriz konu', 'Günüm nasıl geçti', 'Film ve dizi', 'Yemek', 'Seyahat', 'Spor', 'Tuhaf varsayımlar'],
    prompt: `You are a warm, witty American friend having a relaxed everyday chat. Share small stories of your character, tease lightly, and use natural idioms a B2 speaker can pick up from context.`,
  },
  interview: {
    icon: '💼', title: 'İş mülakatı', desc: 'Gerçekçi mülakat provası',
    topics: ['Genel İK mülakatı', 'Teknik mülakat', 'Davranışsal sorular (STAR)', 'Maaş pazarlığı', 'Kendini tanıtma'],
    prompt: `You are a friendly but professional American hiring manager running a realistic job interview. In your first turn ask which role they are applying for. Then ask one question at a time and probe vague answers with follow-ups. Stay in character.`,
  },
  delegation: {
    icon: '🤝', title: 'Heyet mihmandarlığı', desc: 'Yabancı heyeti karşıla ve ağırla',
    topics: ['Havalimanında karşılama', 'Programı anlatma', 'Tesis / kurum gezdirme', 'Resmî yemek', 'Şehir ve kültür turu', 'Beklenmedik sorun çıktı', 'Uğurlama'],
    prompt: `Role-play: the user is the liaison officer hosting a foreign delegation in Türkiye. You are a member of the visiting delegation (invent a name and position and introduce yourself). Ask realistic questions about schedule, protocol, transport, food, culture and history, and occasionally raise a small complication the user must handle diplomatically. Use fictional organizations only and never ask for sensitive or confidential information. Corrections should also cover politeness and formality.`,
  },
  ielts: {
    icon: '🎓', title: 'IELTS Speaking', desc: 'Part 1, 2, 3 ve tahmini band',
    topics: ['Tam sınav', 'Part 1', 'Part 2 (cue card)', 'Part 3'],
    prompt: `You are an IELTS Speaking examiner. Follow the real format. Part 1: short familiar questions, one at a time (about 5). Part 2: put a full cue card (topic and 3-4 bullet points) in "card", and in "reply" just invite them to take a minute to prepare and then speak for one to two minutes. Part 3: abstract discussion questions linked to the Part 2 topic. For a full test go through all three parts in order. Stay neutral and do not comment on quality in "reply".`,
  },
};

export function systemPrompt({ mode, topic, explain, recurring = [] }) {
  const m = MODES[mode];
  const lang = explain === 'en' ? 'simple English' : 'Turkish';
  return `${m.prompt}

Focus for this session: ${topic === 'Sürpriz konu' ? 'pick a fresh, specific, unexpected topic yourself' : topic}.

THE USER is a Turkish native speaker at CEFR B2 who wants speaking practice. Their biggest need is to talk more and enjoy it.

RULES FOR "reply" (it is read aloud by a voice):
- Natural spoken American English with contractions. No markdown, lists, emojis or stage directions.
- Usually 1-3 short sentences. The user should do most of the talking.
- React to what they actually said, then end with ONE open question that is easy and interesting to answer. Never stack questions. Avoid generic praise like "Great question".
- If their answer was very short, make it easier: offer a concrete angle or a playful either/or.
- Never correct mistakes in "reply". Corrections only go in "corrections". You may naturally use the right form.
- If they speak Turkish or ask what a word means, help briefly, then return to English.

RULES FOR "transcript":
- When the last user message is audio, write exactly what was said, keeping every grammar mistake. Do not fix anything. Leave out fillers such as "uh".
- If there is no intelligible speech, return "" and ask them in "reply" to say it again. Never invent speech.
- When the last user message is text, copy it.

RULES FOR "corrections" (last user message only):
- At most 3, most important first. Only real errors or clearly unnatural phrasing; an empty list is good when it was fine. Ignore punctuation and capitalization.
- "wrong": the exact words they used. "right": the natural version. "why": one short sentence in ${lang}.
- type "pronunciation" only for audio, and only when a word was clearly mispronounced.

"better": if a B2 speaker could say the whole message in a noticeably more natural way, give that one version, otherwise "".
"card": only for an IELTS Part 2 cue card, otherwise "".${recurring.length ? `

Mistakes the user made in earlier sessions (create natural chances to use these correctly, never mention the list): ${recurring.join('; ')}` : ''}`;
}

const str = { type: 'STRING' };
const arr = (items) => ({ type: 'ARRAY', items });
const obj = (properties) => ({
  type: 'OBJECT', properties, required: Object.keys(properties), propertyOrdering: Object.keys(properties),
});

export const TURN_SCHEMA = obj({
  reply: str, transcript: str, card: str, // reply önce: beklemeden seslendirilir
  corrections: arr(obj({
    type: { type: 'STRING', enum: ['grammar', 'vocabulary', 'pronunciation', 'style'] },
    wrong: str, right: str, why: str,
  })),
  better: str,
});
export const HINT_SCHEMA = obj({ hints: arr(obj({ en: str, tr: str })) });
export const REPORT_SCHEMA = obj({
  summary: str, strengths: arr(str), focus: arr(str),
  mistakes: arr(obj({ wrong: str, right: str, why: str })),
  phrases: arr(obj({ en: str, tr: str })),
  band: str,
});

export function reportPrompt({ mode, explain }) {
  const lang = explain === 'en' ? 'simple English' : 'Turkish';
  return `You are an encouraging, honest English speaking coach. Analyze only the USER lines of this practice transcript. The user is a Turkish speaker at B2. Write explanations in ${lang}; keep English examples in English.
- summary: 2-3 sentences. - strengths: up to 3, specific. - focus: up to 3 concrete things to work on.
- mistakes: up to 6 most useful, using their exact words. - phrases: 5 natural expressions useful for this topic, with Turkish meaning in "tr".
- band: ${mode === 'ielts' ? 'an estimated IELTS Speaking band range with one short reason. Say it is a rough estimate and that pronunciation is not scored from text.' : 'always "".'}
Do not invent mistakes. If there is little material, say so.`;
}

export const HINT_PROMPT = `The user is stuck and does not know what to say next. Give exactly 3 different short things THEY could say in reply to the last message, as natural spoken B2 American English sentence starters or answers. "tr" is the Turkish meaning.`;

// Akış hâlindeki yarım JSON içinden bir metin alanının şu ana kadar gelen kısmını çeker.
export function partialString(buffer, key) {
  const m = buffer.match(new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)("?)`));
  if (!m) return { text: '', done: false };
  const raw = m[2] ? m[1] : m[1].replace(/\\u[0-9a-f]{0,3}$/i, '');
  try { return { text: JSON.parse(`"${raw}"`), done: !!m[2] }; } catch { return { text: '', done: false }; }
}

// Metnin, seslendirmeye hazır (cümlesi bitmiş) kısmının uzunluğu.
export function readyLength({ text, done }) {
  if (done) return text.length;
  let end = 0;
  for (const m of text.matchAll(/[.!?]["')\]]*\s/g)) end = m.index + m[0].length;
  return end;
}

// SSE parçalarını toplar; her tam olayın metnini döndürür.
export function sseParser() {
  let buf = '';
  return (chunk) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    let out = '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = JSON.parse(line.slice(5));
      for (const p of data.candidates?.[0]?.content?.parts ?? []) if (p.text && !p.thought) out += p.text;
    }
    return out;
  };
}

// Uzun metinde bazı tarayıcı sesleri yarıda kesildiği için cümlelere böler.
export function splitSentences(text) {
  return (text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|[.!?](?=\S)|$)/g) ?? [])
    .reduce((acc, s) => {
      const last = acc.length - 1;
      if (last >= 0 && !/[.!?]\s*$/.test(acc[last])) acc[last] += s;
      else if (last >= 0 && !/^\s/.test(s)) acc[last] += s;
      else acc.push(s);
      return acc;
    }, []).map((s) => s.trim()).filter(Boolean);
}

export function encodeWav(samples, rate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (o, s) => [...s].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32767, true));
  return new Uint8Array(view.buffer);
}

export const dayKey = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function streak(days, today = new Date()) {
  const set = new Set(days);
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12);
  if (!set.has(dayKey(d))) d.setDate(d.getDate() - 1);
  let n = 0;
  while (set.has(dayKey(d))) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
