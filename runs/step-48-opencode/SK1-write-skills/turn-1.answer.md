Proje yapısını inceledim: bağımlılıksız, düz Java ile yazılmış küçük bir sipariş kütüphanesi (`Urun`, `Kalem`, `Siparis`) ve çerçevesiz bir test sınıfı var. Şimdi önce verilen derleme/test komutlarının bu makinede çalıştığını doğrulayayım:

Komutlar çalışıyor. Şimdi iki skill'i oluşturuyorum:

Şimdi kodlama kuralları skill'ini yazıyorum — kuralları mevcut koddan çıkarıyorum:

Betikleri çalıştırılabilir yapıp hem proje kökünden hem de bir alt klasörden test ediyorum:

Betikler proje dışında olduğundan tam yol ile denemeliyim:

İki betik de çalışıyor. Doğrulama sırasında oluşan `out/` klasörünü silip projeyi bulduğum hale getiriyorum:

Tamamdır. Projeyi inceledim ve iki skill'i Kurultay'ın proje skill klasörüne (`.../projects/java-siparis-048fa0e2b2/skills`) ekledim. Proje koduna dokunmadım.

## İncelenen proje
Bağımlılıksız, araçsız (Maven/Gradle yok) düz bir Java sipariş kütüphanesi: `src/siparis` içinde `Urun`, `Kalem`, `Siparis` (değişmez alan sınıfları, akıcı `ekle` API'si, kuruşa yuvarlama) ve `test/siparis/SiparisTest` içinde çerçevesiz bir test `main`'i var.

## Oluşturulan skill'ler

**1. `siparis-derle-test`** — derleme ve test:
- `scripts/derle.sh`: `javac -d out src/siparis/*.java test/siparis/*.java`
- `scripts/test.sh`: derleme + `java -cp out siparis.SiparisTest`
- SKILL.md'de beklenen çıktı (`ok …` satırları, `all tests passed`, çıkış kodu 0/1) ve `out/` klasörünün üretilen dosya olduğu notu var. Betikler, `kurultay.config.json` dosyasına kadar yukarı gezinerek proje kökünü kendileri bulur.

**2. `siparis-kodlama-kurallari`** — kodlama kuralları, mevcut koddan çıkarıldı:
- Düz Java, bağımlılık ve test çerçevesi yok; `src/siparis` + `test/siparis`, ortak `siparis` paketi
- Tanıtıcılarda ASCII Türkçe (ş/ı/ü yok), Türkçe karakterler yalnızca yorum ve dizgi sabitlerinde, dosyalar UTF-8
- `public final` değişmez sınıflar, `private final` alanlar, `get/set` öneki yok (`ad()`, `tutar()`), akıcı API (`ekle` → `this`), delege eden aşırı yüklemeler
- Kurucuda doğrulama, kısa İngilizce `IllegalArgumentException` iletileri; para `double`, `Math.round(t*100)/100.0` ile 2 haneye yuvarlama
- Tek satırlık İngilizce Javadoc, 4 boşluk girinti, tek satırlık erişiciler
- Çerçevesiz test kalıbı: `esit(beklenen, gercek, ne)`, 0.001 tolerans, `System.exit(1)` ve `all tests passed`

## Doğrulama
Verilen komutlar çalışıyor: `test.sh` proje kökünden `all tests passed` + çıkış 0 verdi; `derle.sh` bir alt klasörden de çalıştı (kök bulma doğru). Doğrulama sırasında oluşan `out/` klasörünü sildim; proje, bulduğum dosya listesiyle birebir aynı kaldı.