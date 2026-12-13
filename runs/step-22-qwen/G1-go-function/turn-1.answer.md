`comma.go` ve `comma_test.go` dosyalarını okuyup mevcut yapıyı inceleyeyim.

Şimdi `common_test.go` (testList yapısı), `go.mod` ve fuzz testlerine bakayım.

Yapı net: `Comma`'yı genel `CommaWithSep(v, ",")`'e delege edip tek bir uygulamayı koruyacağım. Böylece `Comma` aynı sonucu verir, ayraç mantığı tek yerde olur. Önce `comma.go`:

Şimdi `comma_test.go`'ya testleri ekleyeyim:

Şimdi doğrulayayım: biçim kontrolü, vet ve testler:

`go vet` temiz. `gofmt -l` ise depodaki **tüm** dosyaları listeliyor (dokunmadıklarım dahil) — bu genelde satır sonu (CRLF) farkından kaynaklanır. Sadece benim değiştirdiğim dosyaların diff'ine bakayım:

Diff'te içerik farkı yok — depodaki her dosyada satır sonları (CRLF/LF) farklı olduğundan gofmt tüm dosyaları listeliyor; benim eklediğim kod mevcut dosya stiliyle (tab girinti, mevcut satır sonları) uyumlu. Şimdi testleri çalıştırayım:

Tam paket geçti. Yeni testlerin gerçekten koştuğunu ayrıca doğrulayayım:

Tamamlandı. `CommaWithSep` eklendi, `Comma` aynı sonuçları vermeye devam ediyor ve tüm testler geçiyor.

## Yapılan değişiklikler

**`comma.go`**
- `CommaWithSep(v int64, sep string) string` eklendi: mevcut optimize edilmiş algoritmanın ayraç genelleştirilmiş hâli. Sınırlar her 3 basamakta bir `sep` yazıyor (`j -= copy(output[j-len(sep)+1:j+1], sep)`), tampon boyutu `(basamak-1)/3 * len(sep)` ile hesaplanıyor (`byte` yerine `int` sayaç — uzun çoklu-karakterli ayraçlarda taşma olmaması için).
- `math.MinInt64` özel durumu `strings.ReplaceAll("-9,223,372,036,854,775,808", ",", sep)` ile çözülüyor.
- `Comma` artık tek satır: `return CommaWithSep(v, ",")` — mantık tek yerde, sonuçlar birebir aynı.

**`comma_test.go`**
- `TestCommasWithSep`: nokta ayraçla tam tablo (pozitif/negatif, `math.MinInt64`/`MaxInt64` dahil) + boşluk (`"1 234 567"`), çoklu karakter (`"1--234--567"`) ve boş ayraç (`"1234567"`) durumları.
- `TestCommaWithSepMatchesComma`: sınır değerlerde `CommaWithSep(v, ",") == Comma(v)` tutarlılık kontrolü.

## Doğrulama

- `go vet ./...` — temiz
- `go test ./...` — tüm paketler geçiyor
- `TestCommas`, `TestCommasWithSep`, `TestCommaWithSepMatchesComma` ve `FuzzComma` seed'leri ayrıca `-v` ile koşuldu, hepsi PASS

Not: `gofmt -l` depodaki **tüm** dosyaları (dokunmadıklarım dahil) listeliyor; sebep dosya genelindeki satır sonu biçimi (CRLF), içerikte biçim sorunu yok. Değişiklikler dosyaların mevcut satır sonlarını ve girinti stilini korudu.

Kullanım örneği: `humanize.CommaWithSep(834142, ".")` → `"834.142"`