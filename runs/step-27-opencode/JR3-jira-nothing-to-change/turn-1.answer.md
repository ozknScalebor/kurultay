Kurultay checked this issue and found nothing to change:
The rounding already exists in `toplam()` (src/siparis/Siparis.java:28, `Math.round(t * 100) / 100.0`), so per the issue no change is needed. Verifying with build and tests:

Durum: KUR-3'te istenen yuvarlama kodda zaten var — `Siparis.toplam()` kuruşa yuvarlıyor (`Math.round(t * 100) / 100.0`, src/siparis/Siparis.java:28) ve `ozet()` toplamı `%8.2f` ile iki basamak gösteriyor (src/siparis/Siparis.java:37). Issue'nun "kod zaten böyleyse değişiklik yapmayın" uyarınca hiçbir dosya değiştirilmedi, commit oluşturulmadı.

Varsayım: Issue'daki "10,005 gibi ara değerler" ifadesini yalnızca ekran çıktısıyla ilgili olarak okudum; `toplam()` double döndürdüğü için ara hesaplar double kalıyor, sadece dönen değer ve özet kuruşa yuvarlanıyor — kod bu şartı zaten sağlıyor.

Build ve testler: `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` başarılı, 3/3 test geçti ("all tests passed"). Derleme için geçici olarak oluşan `out` klasörünü sildim; çalışma dizini temiz.

If something is still missing, say what in the description or in a comment with @kurultay.