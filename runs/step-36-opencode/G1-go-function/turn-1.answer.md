Şimdi testleri ekliyorum:

Tamamlandı:

- `CommaWithSep(v int64, sep string)` eklendi (comma.go:60) — istenen ayırıcıyı kullanır; çok baytlı ve boş ayırıcıları da destekler. `CommaWithSep(834142, ".")` → `834.142`
- `Comma` hiç değiştirilmedi, aynı sonucu veriyor.
- `comma_test.go`'ya `TestCommaWithSep` (nokta, boşluk, boş ayırıcı, min/max int64 dahil) ve `TestCommaWithSepCommaEquivalence` (`CommaWithSep(v, ",") == Comma(v)`) testleri eklendi; tüm testler ve `go vet` geçiyor.