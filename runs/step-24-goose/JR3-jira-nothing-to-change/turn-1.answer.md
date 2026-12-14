Kurultay checked this issue and found nothing to change:
KUR-3 kapsamında koda baktım: `Siparis.toplam()` zaten `Math.round(t * 100) / 100.0` ile iki basamağa yuvarlıyor, `ozet()` de `%.2f` ile ekrana yazıyor. Doğrulamak için derleyip testleri koşturayım.

## KUR-3 durumu: Kod zaten istenen şekilde – değişiklik yapılmadı

İsteği inceledim; **`Siparis.toplam` zaten kuruşa (iki ondalık basamağa) yuvarlanıyor**, bu yüzden konu talimatındaki "kod zaten böyleyse değişiklik yapmayın" maddesi gereği hiçbir dosyaya dokunmadım.

**Kanıtlar:**

1. **`src/siparis/Siparis.java` – `toplam()`** (satır ~27):
   ```java
   public double toplam() {
       double t = 0;
       for (Kalem k : kalemler) t += k.tutar();
       return Math.round(t * 100) / 100.0;   // kuruşa yuvarlama
   }
   ```
   Toplam, `Math.round(t * 100) / 100.0` ile en yakın kuruşa (half-up) yuvarlanıp döndürülüyor; çift hassasiyetli ara değer dışarı sızmıyor.

2. **`src/siparis/Siparis.java` – `ozet()`**: Hem kalem satırları hem de "Toplam" satırı `String.format("… %8.2f TL", …)` ile yazılıyor. Ekrana çıktı her zaman tam iki basamakla basılır; **10,005 gibi üç basamaklı ara değer ekranda asla görünemez.**

**Yaptığım varsayım:** Konu metni "durumu yazın" dediği için yalnızca mevcut kodu doğruladım ve raporladım; mevcut `Math.round(x*100)/100.0` yaklaşımındaki (negatif olmayan tutarlar için) uç nokta davranışlarını yeniden tasarlamadım.

**Derleme ve testler:** Proje klasöründe `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` komutunu koş

If something is still missing, say what in the description or in a comment with @kurultay.