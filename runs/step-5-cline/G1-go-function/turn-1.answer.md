Proje yapısını inceleyip mevcut `Comma` fonksiyonunu ve test dosyasını anlamam gerekiyor. Önce ilgili dosyaları okuyayım.

`comma.go` yapısını anladım. Şimdi kalan bağlam dosyalarını (fuzz testi, ortak test yardımcıları, go.mod, README) kontrol edeyim.

Bağlam netleşti. Şimdi `commaf.go` (çakışma olup olmadığını kontrol için) ve README'ye bakıp, Go araç zincirinin kullanılabilirliğini doğrulayayım.

Tüm bağlam elimde. Planım şu şekilde:

**Plan:**
1. **`comma.go`**: `CommaWithSep(v int64, sep string) string` fonksiyonunu ekleyeceğim — mevcut `Comma`'nın bayt-verimli mantığını genelleştirip ayırıcıyı parametreleştirecek (çok baytlı UTF-8 ve boş ayırıcı dahil). `Comma` ise `CommaWithSep(v, ",")`'e delege edecek; böylece tüm girdilerde (`MinInt64` dahil) birebir aynı sonucu garanti eder.
2. **`comma_test.go`**: `testList` konvansiyonuna uygun tablo testi (nokta, tire, boşluk, çok baytlı `·`, ` | `, boş ayırıcı; negatifler, `MinInt64`/`MaxInt64`), `CommaWithSep(v, ",") == Comma(v)` denklik testi ve bağımsız bir referans implementasyona karşı farklılaştırılmış (differential) test + benchmark ekleyeceğim.
3. README'nin "Commas" bölümüne kısa bir `CommaWithSep` örneği ekleyeceğim (repoda her fonksiyon belgeleniyor).
4. `gofmt`, `go vet` ve `go test ./...` ile doğrulayacağım.

Önce `comma.go`'yu güncelliyorum:

Şimdi `comma_test.go`'ya testleri ekliyorum:

README'ye kısa bir `CommaWithSep` örneği ekleyip doğrulama komutlarını çalıştırıyorum:

`go vet` temiz. `gofmt -l` tüm dosyaları listeliyor (dokunmadığım `big.go`, `times.go` vb. dahil) — bu, depo genelinde var olan bir durum (muhtemelen CRLF satır sonları) olduğunu gösteriyor. Bunu teyit edeyim:

Testler tam olarak görevini yaptı: `MinInt64` özel durumundaki gruplama döngümde hata var — ayırıcıyı yanlış indekste yerleştiriyorum (`i%3 == 0` yerine `i%3 == 1` olmalı, çünkü ilk grup tek haneli). Ayrıca `gofmt` farkının tamamı CRLF satır sonu farkı (depo genelinde önceden var olan durum, tüm dosyalar etkileniyor) — buna dokunmayacağım. Hatayı düzeltiyorum:

Şimdi tüm testleri yeniden çalıştırıp ekstra olarak kısa bir fuzz oturumu da yürüteceğim:

Birim testlerin tümü geçti. Fuzz komutu aracın 30 sn zaman aşımına takıldı; daha kısa süreyle tekrar deneyip son durumun diff'ini de inceleyeyim:

Fuzz testi 300 binden fazla girdiyle temiz geçti. Son olarak güncellenen `comma.go`'yu gözden geçirip yeni benchmark'ı da doğrulayayım:

Görev tamamlandı. Tüm doğrulamalar başarıyla geçti.

## Yapılan Değişiklikler

### 1. `comma.go` — `CommaWithSep` fonksiyonu eklendi
- **`Comma(v int64)`** artık `CommaWithSep(v, ",")` çağrısını yaparak delege ediyor — bu, tüm girdilerde (MinInt64 dahil) birebir aynı sonucu garanti eder ve kod tekrarını önler.
- **`CommaWithSep(v int64, sep string)`** eklendi: mevcut `Comma`'nın bayt-verimli mantığını (ön ek hilesi, basamak sayma, ters doldurma) genelleştirir:
  - Herhangi bir ayırıcı desteklenir: tek bayt (`.`), çok baytlı UTF-8 (`·`), çok karakterli (`" | "`), boş `""` (gruplamasız çıktı verir).
  - `MinInt64` özel durumu (`-9223372036854775808` işaretine çevrilemediği için) artık ayırıcıyı rakam dizisine yerleştiren genel bir `strings.Builder` yoluyla işleniyor.
- Performans: `BenchmarkCommasWithSep` ≈ 90 ns/op (mevcut `Comma` ≈ 120 ns/op).

### 2. `comma_test.go` — testler eklendi
- **`TestCommasWithSep`**: mevcut `testList` konvansiyonuyla tablo testi — Türkçe için nokta (`1.000`), tire, boşluk, çok baytlı `·`, `" | "`, boş ayırıcı; negatif sayılar ve `MinInt64`/`MaxInt64` dahil.
- **`TestCommaWithSepMatchesComma`**: sınır değerlerinde `CommaWithSep(v, ",") == Comma(v)` eşitliğini doğrular ("Comma aynı sonucu vermeye devam etsin" şartı).
- **`TestCommaWithSepReference`**: `strings.Join` tabanlı bağımsız bir referans implementasyona karşı 8 ayırıcı × 44 değer = 352 karşılaştırmalık farklılaştırılmış test.
- **`BenchmarkCommasWithSep`**: mevcut benchmark stiliyle uyumlu.

### 3. `README.markdown` — "Commas" bölümüne kısa örnek eklendi (`humanize.CommaWithSep(6582491, ".")` → `6.582.491`).

## Doğrulama Sonuçları
- ✅ `go test ./...` — iki paket de geçti
- ✅ `go vet ./...` — temiz
- ✅ `go test -fuzz FuzzComma -fuzztime 8s` — 306.000+ çalıştırma, hata yok
- ✅ `go test -bench` — benchmark'lar çalışıyor

**Not:** Eklediğim farklılaştırılmış test geliştirme sırasında bir gerçek hata yakaladı (MinInt64 yolunda ayırıcının `i%3 == 0` yerine `i%3 == 1` konumuna yerleştirilmesi gerekiyordu) ve düzeltildi. Ayrıca `gofmt -l` tüm dosyaları listeliyor; bu, repoda önceden var olan CRLF satır sonu durumunun (dokunmadığım dosyalar dahil) bir sonucu — depo stiliyle tutarlı kalması için biçimlendirmeye dokunmadım.