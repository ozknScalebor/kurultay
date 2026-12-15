Kurultay checked this issue and found nothing to change:
KUR-3 görevine bakıyorum: `Siparis.toplam`'ın kuruşa (iki ondalık basamak) yuvarlanıp yuvarlanmadığını kontrol edeceğim. Önce ilgili kaynak dosyaları okuyayım.

Dosyaları inceledim. Şimdi projenin yapılandırmasını ve README'yi de hızlıca kontrol edip ardından derleme/test çalıştıracağım.

Kaynak kodu durum: `Siparis.toplam()` zaten `Math.round(t * 100) / 100.0` ile kuruşa yuvarlıyor. Şimdi projenin derleme ve test komutlarını çalıştırıp, 10,005 gibi üç basamaklı ara değer için de küçük bir geçici kontrol yapacağım.

Derleme ve mevcut testler geçti. Şimdi 10,005 gibi üç basamaklı ara değeri doğrulamak için geçici bir kontrol dosyası oluşturup çalıştıracağım (sonunda sileceğim).

Kontrol sonucu: 10,005'lik ara değer toplamda kuruşa yuvarlanıyor (`toplam = 10.0`, ×100 tam sayı) ve ekranda `10.00 TL` şeklinde iki basamakla görünüyor. Şimdi geçici kontrol dosyasını ve derleme çıktısını temizleyip projeyi olduğuna getiriyorum.

## KUR-3 Sonuç: Değişiklik gerekmedi — kod zaten istenen davranışı yapıyor

**Durum (issue'nun istediği gibi yazılı):** `Siparis.toplam` kuruşa yuvarlanıyor; kodda hiçbir değişiklik yapılmadı, commit atılmadı.

**Kanıt:**
- `src/siparis/Siparis.java` → `toplam()`: `return Math.round(t * 100) / 100.0;` — toplam, kalemler toplandıktan sonra kuruşa (iki ondalık basamağa) yuvarlanıyor. Dönen değer her zaman 100'ün tam katı bölü 100, yani üçüncü basamak taşımıyor.
- `src/siparis/Siparis.java` → `ozet()`: hem satır tutarları hem toplam `%8.2f` ile formatlanıyor, e

If something is still missing, say what in the description or in a comment with @kurultay.