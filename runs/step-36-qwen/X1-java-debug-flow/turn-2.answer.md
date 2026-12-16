Evet, bulduğum neden bu örnekği tam olarak açıklıyor — müşterinin gördüğü 59,70 TL tesadüf değil, tam da o hatanın imzası:

- **Özette çıkan 59,70 TL** = 19,90 × 3, yani **indirimsiz brüt tutar**. `Kalem.tutar()` içindeki `indirimYuzde / 100` tam sayı bölmesi olduğu için `15 / 100 = 0` → `1 − 0 = 1` → tutar = brüt × 1 = **59,70**. İndirim %15 diye yazılıp hiç uygulanmıyor.
- **Beklenen 50,75 TL** = 59,70 × 0,85 = 50,745 → kuruşa yuvarlayınca 50,75. Doğru formül (`indirimYuzde / 100.0`) tam olarak bunu verirdi.
- **"İndirimsiz siparişler doğru"** gözlemi de uyumlu: hata yalnızca indirim %1–99 arasındayken etkin; %0'da `0/100 = 0` zaten doğru sonuç veriyor. Testlerin hepsi %0 indirimli olduğu için pakil yeşil kalıyor.

Yani: görülen değer (59,70) ile beklenen değer (50,75) arasındaki fark, indirimin tamamının düşmemesinden kaynaklanan 8,95 TL'lik fark — yüzdesi yanlış, kısmi ya da yuvarlamadan kaynaklı bir sapma değil.

Küçük bir not: 50,745 tam yarım-kuruş sınırı olduğundan, `double` aritmetiğinde (19,90 tam temsil edilemediği için) düzeltme sonrasında bu satır 50,74 ile 50,75 arasında bir kuruş oynayabilir. Bu, daha önce işaretlediğim "para için `double`" ikincil riskinin somut örneği; ana nedeni çözer, ama kalıcı kesinlik için kuruş bazlı tam sayı ya da `BigDecimal` düşünülmeli.

Hâlâ hiçbir şeyi değiştirmedim. Düzeltmeyi (`/100.0`) ve %1–99 indirimlerini kapsayan testleri uygulamamı isterseniz hazırım.