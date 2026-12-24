// content/*.txt → public/lessons/*.json   Çalıştır: node tools/build-lessons.mjs
// Biçim: "@ kategori | sıra | görsel açıklaması", sonra her ders için
//   "# sıra [kimlik] | başlık" (sıra 4–10, kolaydan zora; levelOf ile seviyeye çevrilir ve kimliğin parçasıdır), paragraflar, "= kelime | tür | ipa | tanım | tr | örnek" ×6,
//   "?" anlama ×3, "!" tartışma ×4, "*" ileri tartışma ×4.
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { CATS, LEVELS, levelOf, knownWords } from '../public/logic.js';

const root = new URL('../', import.meta.url);
const POS = { n: 'noun', v: 'verb', adj: 'adjective', adv: 'adverb', pv: 'phrasal verb', phr: 'phrase', prep: 'preposition', conj: 'conjunction' };
const BRITISH = /\b(?:(?:col|fav|behavi|neighb|lab|hon|flav|rum|harb)our\w*|(?:theat|cent|\w*met|lit|fib)res?|(?:organ|real|recogn|apolog|critic|emphas|memor|minim|maxim|summar|symbol|modern|civil)is(?:e[sd]?|ing|ation)|(?:anal|paral)ys(?:e|ed|ing)|travell\w+|programmes?|grey|cheques?|tyres?|aeroplanes?|defence|licence|whilst)\b/i;
export const words = (text) => text.match(/[\p{L}\p{N}]+(?:['’.,-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
const curl = (s) => s.replace(/(^|[\s(—])"/g, '$1“').replace(/"/g, '”').replace(/(^|[\s(“])'/g, '$1‘').replace(/'/g, '’');
const has = (text, [word, pos]) => knownWords(text, [{ word, pos }]).some((x) => x.known);

export function build() {
  const errors = [], notes = [], lessons = [], pics = {}, titles = new Map();
  for (const file of readdirSync(new URL('content/', root)).filter((f) => f.endsWith('.txt'))) {
    const pic = file.slice(0, -4);
    let cat, order, l;
    for (const raw of readFileSync(new URL(`content/${file}`, root), 'utf8').split(/\r?\n/)) {
      const line = curl(raw.trim()), rest = line.slice(1).trim();
      if (!line) continue;
      if (line[0] === '@') { let alt; [cat, order, alt] = rest.split(' | '); pics[pic] = alt; continue; }
      if (line[0] === '#') {
        const [, n, id, title] = rest.match(/^(\d+)(?: (r-[\w-]+))? \| (.+)$/) ?? [];
        l = { id: id ?? `r-${pic}-${n}`, cat, n: Number(n), level: levelOf(n), title, pic, order: Number(order), article: [], vocabulary: [], questions: [], discussion: [], further: [] };
        lessons.push(l);
      } else if (line[0] === '=') {
        const v = rest.split(' | ');
        l.vocabulary.push([v[0], POS[v[1]] ?? `?${v[1]}`, `/${v[2]}/`, ...v.slice(3)]);
      } else if (line[0] === '?') l.questions.push(rest);
      else if (line[0] === '!') l.discussion.push(rest);
      else if (line[0] === '*') l.further.push(rest);
      else l.article.push(line);
    }
  }
  for (const l of lessons) {
    const text = l.article.join(' '), at = `${l.pic} ${l.n}`, bad = (m) => errors.push(`${at}: ${m}`);
    const [min, max] = LEVELS[l.level]?.guide.match(/(\d+)-(\d+) words/).slice(1).map(Number) ?? [0, 0];
    l.words = words(text);
    if (!CATS[l.cat]) bad(`kategori ${l.cat}`);
    if (!l.title) bad('başlık yok');
    if (titles.has(l.title)) bad(`başlık tekrar: ${titles.get(l.title)}`); else titles.set(l.title, at);
    if (l.words < min - 5 || l.words > max + 5) bad(`${l.words} kelime (${min}-${max})`);
    if (l.article.length < 4 || l.article.length > 5) bad(`${l.article.length} paragraf`);
    if (l.vocabulary.length !== 6 || l.vocabulary.some((v) => v.length !== 6 || v.some((x) => !x || x.startsWith('?')))) bad(`kelime listesi: ${l.vocabulary.filter((v) => v.length !== 6 || v.some((x) => !x || x.startsWith('?'))).map((v) => v[0])} (${l.vocabulary.length})`);
    if (l.questions.length !== 3 || l.discussion.length !== 4 || l.further.length !== 4) bad(`sorular ${l.questions.length}/${l.discussion.length}/${l.further.length}`);
    const all = [text, ...l.vocabulary.map((v) => v[3] + ' ' + v[5]), ...l.questions, ...l.discussion, ...l.further].join(' ');
    const gb = all.match(BRITISH); if (gb) bad(`İngiliz yazımı: ${gb[0]}`);
    for (const v of l.vocabulary) {
      if (!l.article.some((p) => has(p, v))) notes.push(`${at}: "${v[0]}" metinde yok?`);
      if (v[5] && !has(v[5], v)) notes.push(`${at}: "${v[0]}" örnekte yok?`);
    }
  }
  const ids = new Set(lessons.map((l) => l.id));
  if (ids.size !== lessons.length) errors.push('kimlik tekrarı');
  const cats = Object.keys(CATS);
  lessons.sort((a, b) => a.n - b.n || a.order - b.order || cats.indexOf(a.cat) - cats.indexOf(b.cat));
  // Aynı seviyede aynı görseli kullanan ikinci ders listede yakın çekimle gösterilir.
  const used = new Set();
  for (const l of lessons) { const k = `${l.level} ${l.pic}`; if (used.has(k)) l.close = true; used.add(k); }
  const files = { 'index.json': `{"pics":${JSON.stringify(pics)},\n"lessons":[\n${lessons.map(({ id, cat, level, title, pic, words, close }) => JSON.stringify({ id, cat, level, title, pic, words, close })).join(',\n')}\n]}\n` };
  for (const c of cats) {
    files[`${c}.json`] = `{\n${lessons.filter((l) => l.cat === c).map(({ id, article, vocabulary, questions, discussion, further }) =>
      `${JSON.stringify(id)}:${JSON.stringify({ article, vocabulary, questions, discussion, further })}`).join(',\n')}\n}\n`;
  }
  return { errors, notes, lessons, files };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/').split('/').pop())) {
  const { errors, notes, lessons, files } = build();
  mkdirSync(new URL('public/lessons/', root), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(new URL(`public/lessons/${name}`, root), text);
  const table = Object.keys(CATS).map((c) => `${c.padEnd(9)}${Object.keys(LEVELS).map((n) => String(lessons.filter((l) => l.cat === c && l.level === n).length).padStart(4)).join('')}`);
  console.log(`${' '.repeat(9)}${Object.keys(LEVELS).map((n) => n.padStart(4)).join('')}\n${table.join('\n')}\nToplam ${lessons.length} ders`);
  if (notes.length) console.log(`Bak:\n  ${notes.join('\n  ')}`);
  if (errors.length) { console.error(`HATA:\n  ${errors.join('\n  ')}`); process.exitCode = 1; }
}
