# Spokenova
Sesli İngilizce pratik PWA'sı. Derleme ve bağımlılık yok.

- Çalıştır: `baslat.bat` (http://localhost:5177). Test: `node --test`
- `public/logic.js`: senaryolar, promptlar, kategoriler, seviyeler (`LEVELS`), model listesi, saf fonksiyonlar
- `public/account.js`: Google ile giriş, davetle üyelik, eski profillerin hesaba taşınması. Biri giriş yapana kadar `app.js` çalışmaz
- `public/cloud.js`: Firebase'e SDK'sız erişim (giriş, üyelik, davet, ortak anahtar, kayıtlar). `public/sync.js`: iki cihazın kayıtlarını kayıpsız birleştirir
- `public/app.js`: Gemini isteği, mikrofon, seslendirme, ekranlar
- `public/live.js`: canlı sohbet bağlantısı (Google Live API, WebSocket) ve gelen sesin çalınması. `public/mic.js`: mikrofonu 16 kHz parçalara çevirir
- Canlı sohbet (varsayılan): ses konuşurken akar → bot sesle cevap verir → düzeltmeler arkadan ayrı istekle gelir
- Normal sohbet (ayarlardan ya da canlı bağlantı kurulamayınca kendiliğinden): kayıt → WAV → Gemini (yazıya döküm + yanıt + düzeltme tek istekte) → tarayıcı sesi
- “Eller serbest” (bot susunca mikrofon açılır) yeni üyede açık başlar (`account.js`, `create`); hesabın tercihidir, cihazlar arasında eşitlenir
- Okuma dersi: Article → Vocabulary → Comprehension → Discussion → Further Discussion. Hazır dersten açılır ya da Gemini yazar.

## Hazır dersler
315 ders: 9 kategori × 5 konu × 7 metin. Metinlerin sıra numarası (4–10) `levelOf` ile seviyeye çevrilir: 4 → A1–A2, 5–6 → B1, 7–8 → B2, 9 → C1, 10 → C2. Hepsi bu proje için sıfırdan yazıldı; başka siteden metin veya görsel ekleme.

- Kaynak: `content/<konu>.txt` (biçim `tools/build-lessons.mjs` başında). Değişince `node tools/build-lessons.mjs` çalıştır; `public/lessons/` buradan üretilir, elle düzenleme.
- Yeni konu: `content/x.txt`, `public/img/x.webp` (1200×800), `x-s.webp` (600×400), `sw.js` içindeki `PICS`.
- Ders kimliği (`r-<konu>-<sıra>`) kullanıcının ilerlemesine bağlıdır, değiştirme.
- Görseller yapay zekâ ile üretildi (Google modeli, Higgsfield üzerinden); derste altyazıyla belirtilir.

## Hesaplar ve veri
- Firebase Auth (yalnızca Google ile giriş) + Firestore, ücretsiz Spark planı. `cloud.js` içindeki `CLOUD` değerleri (proje, web anahtarı, Google istemci kimliği) gizli değildir; güvenliği `firestore.rules` sağlar.
- Web anahtarı kilitlidir (Google Cloud > Credentials > Browser key): yalnızca `https://paem2donem.github.io/*` ve `http://localhost:5177/*` adreslerinden, yalnızca Identity Toolkit ve Token Service için çalışır. Kilit Referer'a, o yoksa Origin'e bakar; giriş istekleri bu yüzden `referrerPolicy: 'strict-origin'` ile gider (`cloud.js`, `keyed`).
- Giriş: Google'ın sayfasına gidilir, `#id_token=…` ile dönülür, kimlik Firebase'e verilir. Şifre siteye hiç gelmez. Sitenin adresi değişirse Google Cloud > Credentials içinde iki yere eklenir: Web client'ın dönüş adreslerine (sondaki `/` dahil) ve Browser key'in izinli sitelerine; `http://localhost:5177/` de orada kayıtlıdır.
- Firestore'da ad, e-posta ya da Firebase kimliği hiçbir belgeye yazılmaz. Kişinin belgeleri `SHA-256(Firebase kimliği)` ile adlanır; aynı özeti `cloud.js` (`hash`) ve kurallar (`me()`) hesaplar. Ad ve e-posta yalnızca Firebase Authentication listesinde ve kişinin kendi cihazında durur.
- Belgeler: `app/shared` (ortak Gemini anahtarı, yalnızca üyeler okur), `invites/<kod>` (7 gün, tek kullanım), `members/<özet>` (yalnızca katıldığı kod; yönetici, kurulum koduyla katılandır), `users/<özet>` (kayıtlar, gzip; yalnızca sahibi okur).
- Kurallar: `firestore.rules` içindeki `KURULUM_KODU` yerine gerçek kod konup konsola yapıştırılır. Kodlu hâli `firebase-kurallar.txt` dosyasında, depoya girmez. Yönetici kaydolduğu için kurulum koduyla üyelik 25 Aralık 2026'da kapatıldı. Yönetici hesabı değişecekse `invited()` koşulunun başına geçici olarak `code == '<kurulum kodu>' ||` eklenip yayınlanır, `…/spokenova/#davet=<kurulum kodu>` ile girilir, sonra o parça silinip yeniden yayınlanır.
- Authentication listesinden silinen kişi yeniden girince yeni kimlik alır, eski kayıtlarına ulaşamaz. Birini çıkarmak için uygulamadaki “Çıkar” kullanılır; yeni davetle dönerse kayıtları durur.
- `talk2me-93701` ve `t2m.` uygulamanın eski adından kaldı: proje kimliği değiştirilemez, önek değişirse eski kayıtlar bulunamaz. Kullanıcı ikisini de görmez.
- Bu cihazda: oturum `t2m.session`, kayıtlar `t2m.u-<özet>.<kayıt>`. Bir hesabın verisini başka hesaba gösterme. Gemini anahtarını koda yazma. Yapıştırılan metinler buluta gitmez.
- `img/google.png` Google'ın resmî düğme paketindendir; logoyu ve düğme renklerini değiştirme.
- Kural ve bulut testleri Firestore emülatörü ister (Java): emülatörü aç, `FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 node --test`. Emülatör yoksa atlanır.

## Yayın
https://paem2donem.github.io/spokenova/ (`gh-pages` dalı = `public/` klasörü). Güncelleme: commit, `git push`, sonra `git subtree push --prefix public origin gh-pages`. Bir görsel veya önbellek listesi değişirse `sw.js` içindeki `CACHE` sürümünü artır.
