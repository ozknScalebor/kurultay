Kurultay checked this issue and found nothing to change:
KUR-3 talebini inceliyorum: `Siparis.toplam`'ın kuruşa (iki ondalık basamağa) yuvarlanıp yuvarlanmadığını kontrol edeceğim. Önce kaynak dosyaları okuyayım.

Kod okundu. `Siparis.toplam()` zaten `Math.round(t * 100) / 100.0` ile kuruşa yuvarlıyor; `ozet()` de `%8.2f` ile iki basamak gösteriyor. Şimdi derleyip testleri çalıştırarak ve 10,005 benzeri bir ara değerle hızlı bir yoklama yaparak durumu doğrulayayım.

Derleme ve mevcut testler geçti. Şimdi 10,005 gibi bir ara değerle davranışı doğrulamak için geçici bir yoklama dosyası yazıp çalıştıracapım (sonunda sileceğim).

Yoklama, davranışı doğruladı: 3,335 × 3 = 10,005 ham toplam → `toplam()` 10.0 döndürüyor, `ozet()` iki basamakla "10.00 TL" gösteriyor. Şimdi geçici yoklama dosyasını ve derleme çıktısını temizleyip git durumunu kontrol edeyim.

**Durum: Kod talebi zaten karşılıyor, değişiklik yapılmadı.**

KUR-3'ün istediği davranış mevcut kodda hazır:

- `Siparis.toplam()` (`src/siparis/Siparis.java:24`): satır tutarlarını topladıktan sonra `Math.round(t * 100) / 100.0` ile sonucu kuruşa yuvarlayıp döndürüyor.
- `Siparis.ozet()` (`src/siparis/Siparis.java:32`): hem satır tutarlarını hem de toplamı `%8.2f` ile yazdırıyor, dolayısıyla 10,005 gibi ara değerler ekranda üç basamakla asla görünmüyor.

Bunu doğrulamak için geçici bir yoklama yazıp çalıştırdım: birim fiyatı 3,335 olan ürünün 3 adeti (ham toplam 10,005) ile `toplam()` → `10.0`, `ozet()` çıktısında satır ve toplam `10.00 TL` olarak iki basamakla göründü. Not: IEEE-754

If something is still missing, say what in the description or in a comment with @kurultay.