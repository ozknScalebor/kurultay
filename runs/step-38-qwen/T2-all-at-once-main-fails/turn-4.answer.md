Değişiklik, `toplam()` içindeki yuvarlamayı "sadeleştirip" bölenin sonundaki `.0` işaretini kaldırıyor; ama bu tek karakterlik kısaltma sonucun türünü değiştiriyor. Sağlam buldum → bulamadım: bir **blocker** kaydettim.

- **Bulgu (Siparis.java:28, blocker):** `Math.round(t * 100)` `long` döner; `100` ile bölmek tam sayı bölmesi olur ve kuruşlar atılır. 19,99 TL'lik sipariş 19,0 döner; "kuruşa yuvarlama" sözleşmesi tamamen kaybolur. Yani sadeleştirme, yuvarlamayı değil kuruş bilgisini kaldırıyor. Önerilen düzeltme tek satır: `/ 100.0`.

**Test kapsamı hakkında not:** Mevcut `SiparisTest`'teki tüm toplamlar tam lira (25.00, 55.00, 0.00) olduğundan, testler değişiklikle de değişiklik olmadan da geçer — yani bu hatayı yakalayan hiçbir test yok. 19,99 gibi kuruşlu bir toplamın kapsayan bir durum eklenmesi bu regresyonu bir daha yaşatmaz.

**Kontrol edemediklerim:** Burada derleyip çalıştırmama izin yok; JLS'e göre `long / int` → `long` bölmesi kuralına dayanarak değerlendirdim. `toplam()`'ı çağıran tüm yerleri (`ozet()` ve test) inceledim; projede başka çağıran yok.

**Özet:** Tek satırlık değişiklik, tek satırlık düzeltme: böleni `100.0` yapın (ve mümkünse kuruşlu bir toplam testi ekleyin), aksi hâlde birleşmemeli.
- src/siparis/Siparis.java:28 [blocker] `Math.round(t * 100)` `long` döndüğü için bölenin `100` (int) olması bu bölmeyi tam sayı bölmesine çevirir ve kuruşlar atılır; `double` dönüş değeri ancak tam lira olarak oluşur. Örneğin 19,99 TL'lik tek kalemli siparişte metot 19,99 yerine 19,0 döner; sınıf sözleşmesi ("rounded to kuruş") ve `toplam()` Javadoc'u ("rounded to two decimals") bozulur. Böleni tekrar `100.0` yapın.