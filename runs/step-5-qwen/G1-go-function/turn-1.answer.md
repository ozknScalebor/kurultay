Comma.go dosyasını ve mevcut testleri inceleyip `CommaWithSep` fonksiyonunu ekleyeceğim.

Şimdi `testList` yardımcısını ve go.mod'u kontrol edip değişikliği yapacağım.

`Comma` artık `CommaWithSep`'e delege edecek, ayırıcıyı parametre olarak alan genel implementasyonu yazıyorum.

Şimdi testleri ekliyorum:

Testleri çalıştırıyorum:

Tüm Comma testleri geçti. Paketin tamamının etkilenmediğini doğrulamak için tüm test paketini çalıştırıyorum:

Tamamlandı. Yaptığım değişiklikler:

**`comma.go`**
- `CommaWithSep(v int64, sep string) string` eklendi: Binlik ayırıcıyı parametre olarak alır. Orijinal `Comma` algoritmasının genelleştirilmiş hali — tampon uzunluğu hesabına `len(sep)` dahil edildi, ayırıcılar `copy(output[j+1:], sep)` ile yazılıyor, `math.MinInt64` özel durumu da `strings.Join` ile ayırıcıya uyumlu üretiliyor.
- `Comma(v int64)` artık tek satır: `CommaWithSep(v, ",")` — davranış birebir aynı kalıyor ve kod tekrarı olmuyor.

```go
CommaWithSep(834142, ".")  // 834.142  (Türkçe biçimi)
CommaWithSep(-1234567, ".") // -1.234.567
Comma(834142)               // 834,142  (değişmedi)
```

**`comma_test.go`**
- `TestCommasWithSep`: nokta ayırıcıyla pozitif/negatif, `math.MaxInt64`/`math.MinInt64` ve çok baytlı ayırıcı (`"·"`) durumları.
- `TestCommaWithSepMatchesComma`: sınır değerler dahil `CommaWithSep(v, ",")` ile `Comma(v)` çıktılarının eşdeğerliğini doğruluyor.

**Doğrulama:** `go test ./...` — tüm paketler geçti (humanize ve english), mevcut `FuzzComma` seed'leri dahil.