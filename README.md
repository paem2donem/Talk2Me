# Talk2Me
Sesli İngilizce pratik PWA'sı. Derleme ve bağımlılık yok.

- Çalıştır: `baslat.bat` (http://localhost:5177). Test: `node --test`
- `public/logic.js`: senaryolar, promptlar, model listesi, saf fonksiyonlar
- `public/app.js`: Gemini isteği, mikrofon, seslendirme, ekranlar
- Akış: kayıt → WAV → Gemini (yazıya döküm + yanıt + düzeltme tek istekte) → tarayıcı sesi
- Okuma dersi: Gemini özgün metin üretir (ya da kullanıcı metin yapıştırır) → kelimeler → paragraf paragraf telaffuz kontrolü → Comprehension / Discussion / Further Discussion sohbetleri
- `public/lessons.json` + `public/img/`: bu proje için sıfırdan yazılmış ders ve çizimler. Başka siteden metin/görsel ekleme.
- `public/sync.js`: isteğe bağlı eşitleme; kullanıcının gizli GitHub deposundaki `talk2me.json`. Anahtarlar ve yapıştırılan metinler gönderilmez.
- API anahtarı ve geçmiş tarayıcının localStorage alanında. Anahtarı koda yazma.
- Yayın: https://paem2donem.github.io/Talk2Me/ (`gh-pages` dalı = `public/` klasörü). Güncelleme: commit, `git push`, sonra `git subtree push --prefix public origin gh-pages`
