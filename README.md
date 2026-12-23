# Talk2Me
Sesli İngilizce pratik PWA'sı. Derleme ve bağımlılık yok.

- Çalıştır: `baslat.bat` (http://localhost:5177). Test: `node --test`
- `public/logic.js`: senaryolar, promptlar, kategoriler, zorluklar, model listesi, saf fonksiyonlar
- `public/app.js`: Gemini isteği, mikrofon, seslendirme, ekranlar
- Akış: kayıt → WAV → Gemini (yazıya döküm + yanıt + düzeltme tek istekte) → tarayıcı sesi
- Okuma dersi: Article → Vocabulary → Comprehension → Discussion → Further Discussion. Hazır dersten açılır ya da Gemini yazar.

## Hazır dersler
315 ders: 9 kategori × 7 zorluk (4–10) × 5 konu. Hepsi bu proje için sıfırdan yazıldı; başka siteden metin veya görsel ekleme.

- Kaynak: `content/<konu>.txt` (biçim `tools/build-lessons.mjs` başında). Değişince `node tools/build-lessons.mjs` çalıştır; `public/lessons/` buradan üretilir, elle düzenleme.
- Yeni konu: `content/x.txt`, `public/img/x.webp` (1200×800), `x-s.webp` (600×400), `sw.js` içindeki `PICS`.
- Ders kimliği (`r-<konu>-<zorluk>`) kullanıcının ilerlemesine bağlıdır, değiştirme.
- Görseller yapay zekâ ile üretildi (Google modeli, Higgsfield üzerinden); derste altyazıyla belirtilir.

## Veri
- API anahtarı ve geçmiş tarayıcının localStorage alanında. Anahtarı koda yazma.
- `public/sync.js`: isteğe bağlı eşitleme; kullanıcının gizli GitHub deposundaki `talk2me.json`. Anahtarlar ve yapıştırılan metinler gönderilmez.

## Yayın
https://paem2donem.github.io/Talk2Me/ (`gh-pages` dalı = `public/` klasörü). Güncelleme: commit, `git push`, sonra `git subtree push --prefix public origin gh-pages`. Bir görsel veya önbellek listesi değişirse `sw.js` içindeki `CACHE` sürümünü artır.
