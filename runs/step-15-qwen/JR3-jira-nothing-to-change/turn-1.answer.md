Kurultay checked this issue and found nothing to change:
Sipariş dosyalarını inceleyip `Siparis.toplam` metodunun kuruşa yuvarlama yapıp yapmadığını kontrol edeceğim.

Her iki dosya okundu. Şimdi durumu netleştireyim: `Siparis.toplam()` zaten `Math.round(t * 100) / 100.0` ile kuruşa yuvarlıyor, `ozet()` de `%8.2f` ile iki basamak yazdırıyor. Build ve testleri çalıştırarak doğrulayayım.

Derleme ve testler geçti. `out` klasörünün git durumuna etkisini de kontrol edeyim.

## Durum: Kod zaten istenen gibi — değişiklik yapılmadı

KUR-3'ün istediği yuvarlama `src/siparis/Siparis.java` içinde zaten mevcut:

- **`Siparis.toplam()`** (satır 23–27): satır tutarlarını topladıktan sonra `Math.round(t * 100) / 100.0` ile sonucu kuruşa (iki ondalık basamağa) yuvarlayıp döndürüyor. 10,005 gibi bir ara toplam bu metoddan 10,01 olarak çıkar; üç basamaklı değer sızma ihtimali yok.
- **`Siparis.ozet()`** (satır 30–36): hem kalem tutarlarını hem toplamı `%8.2f` biçimiyle yazdırıyor, yani ekranda daima iki basamak görünür — ara değerler üç basamakla gösterilmiyor.

Bu nedenle issue'nun "kod zaten böyleyse değişiklik yapmayın" koşulu işletildi; hiçbir dosya değiştirilmedi ve commit oluşturulmadı.

## Build ve testler

Proje talimatındaki komutla çalıştırıldı:

```
javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest
```

Sonuç: derleme hatasız, 3/3 test geçti (`two pens`, `pens and a notebook`, `an empty order`), exit code 0. `git status` temiz (`out/` zaten `.gitignore`'da).

If something is still missing, say what in the description or in a comment with @kurultay.