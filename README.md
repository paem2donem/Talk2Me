# Talk2Me
Sesli İngilizce pratik PWA'sı. Derleme ve bağımlılık yok.

- Çalıştır: `baslat.bat` (http://localhost:5177). Test: `node --test`
- `public/logic.js`: senaryolar, promptlar, kategoriler, seviyeler (`LEVELS`), model listesi, saf fonksiyonlar
- `public/profile.js`: profiller (`t2m.people`), seçim ekranı, şifre. Profil açılana kadar `app.js` çalışmaz
- `public/app.js`: Gemini isteği, mikrofon, seslendirme, ekranlar
- `public/live.js`: canlı sohbet bağlantısı (Google Live API, WebSocket) ve gelen sesin çalınması. `public/mic.js`: mikrofonu 16 kHz parçalara çevirir
- Canlı sohbet (varsayılan): ses konuşurken akar → bot sesle cevap verir → düzeltmeler arkadan ayrı istekle gelir
- Normal sohbet (ayarlardan ya da canlı bağlantı kurulamayınca kendiliğinden): kayıt → WAV → Gemini (yazıya döküm + yanıt + düzeltme tek istekte) → tarayıcı sesi
- Okuma dersi: Article → Vocabulary → Comprehension → Discussion → Further Discussion. Hazır dersten açılır ya da Gemini yazar.

## Hazır dersler
315 ders: 9 kategori × 5 konu × 7 metin. Metinlerin sıra numarası (4–10) `levelOf` ile seviyeye çevrilir: 4 → A1–A2, 5–6 → B1, 7–8 → B2, 9 → C1, 10 → C2. Hepsi bu proje için sıfırdan yazıldı; başka siteden metin veya görsel ekleme.

- Kaynak: `content/<konu>.txt` (biçim `tools/build-lessons.mjs` başında). Değişince `node tools/build-lessons.mjs` çalıştır; `public/lessons/` buradan üretilir, elle düzenleme.
- Yeni konu: `content/x.txt`, `public/img/x.webp` (1200×800), `x-s.webp` (600×400), `sw.js` içindeki `PICS`.
- Ders kimliği (`r-<konu>-<sıra>`) kullanıcının ilerlemesine bağlıdır, değiştirme.
- Görseller yapay zekâ ile üretildi (Google modeli, Higgsfield üzerinden); derste altyazıyla belirtilir.

## Veri
- API anahtarı ve geçmiş tarayıcının localStorage alanında. Anahtarı koda yazma.
- Her profilin kayıtları ayrı: ilk profil `t2m.<ad>`, sonrakiler `t2m.<kimlik>.<ad>`. Bir profilin verisini başka profile gösterme.
- `public/sync.js`: isteğe bağlı eşitleme; kullanıcının gizli GitHub deposundaki `talk2me-<profil adı>.json`. Anahtarlar ve yapıştırılan metinler gönderilmez.

## Yayın
https://paem2donem.github.io/Talk2Me/ (`gh-pages` dalı = `public/` klasörü). Güncelleme: commit, `git push`, sonra `git subtree push --prefix public origin gh-pages`. Bir görsel veya önbellek listesi değişirse `sw.js` içindeki `CACHE` sürümünü artır.
