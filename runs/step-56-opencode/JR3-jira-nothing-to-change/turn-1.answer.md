Kurultay checked this issue and found nothing to change:
The code already implements what KUR-3 asks for, so before writing the status I'll run the build and tests to confirm everything works:

The `out` folder was created by my verification run, so I'll remove it to leave the project as it was:

## Durum: Değişiklik gerekmiyor — kod zaten istenen davranışı içeriyor

KUR-3'ün istediği "sipariş toplamının kuruşa (iki ondalık basamağa) yuvarlanması" `src/siparis/Siparis.java` içinde zaten uygulanmış, bu yüzden kodda hiçbir değişiklik yapmadım:

- **`Siparis.toplam()`** (25–29. satırlar): Kalemlerin tutarlarını topladıktan sonra `Math.round(t * 100) / 100.0` ile sonucu iki basamağa yuvarlıyor. Yani 10,005 gibi ara değerler asla `toplam()`'dan üç basamakla çıkmıyor.
- **`Siparis.ozet()`** (32–38. satırlar): Ekrana gösterim de `"%8.2f TL"` formatıyla yapılıyor, yani toplam müşteriye hep iki ondalık basamakla görünüyor; üç basamaklı bir ara değer ekranda belirmiyor.
- Kalem tutarı (`Kalem.tutar()`) ham (yuvarlanmamış) kalıyor ve bu bilinçli görünüyor: yuvarlama tek yerde, sipariş toplamında yapılıyor — indirimli ara tutarların ayrı ayrı yuvarlanmasından doğabilecek sapma bir kez, toplamda gideriliyor.

**Yapılan doğrulama:**
- `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` → derleme başarılı, 3 testin tamamı geçti ("all tests passed").
- Doğrulama için oluşturduğum `out` klasörünü sildim; proje, çalışmaya başlamadan önceki halinde.

**Varsayım:** Issue "kod zaten böyleyse değişiklik yapmayın" de

If something is still missing, say what in the description or in a comment with @kurultay.