Evet, tam olarak açıklıyor. Senin örneğinle hızlıca doğrulayayım:

Evet, senin verdiğin rakam birebir açıklıyor — kodda yine hiçbir şey değiştirdim, sadece geçici klasörde kontrol ettim.

## Senin örneğin üzerinden

`Kalem.tutar()` içindeki satır (src/siparis/Kalem.java:26):

```java
return brut * (1 - indirimYuzde / 100);
```

- `indirimYuzde` 15 → `15 / 100` tam sayı bölmesi olduğu için **0** çıkar
- Çarpan `1 - 0 = 1` olur → indirim tamamen yok sayılır
- Sonuç: 19,90 × 3 = **59,70 TL** (özette görünen)
- Olması gereken: 59,70 × 0,85 = 50,745 → **50,75 TL** (senin beklediğin)

Ürettiğim çıktı, müşterinin gördüğüyle birebir aynı:

```
Kitap        x3      59.70 TL
Toplam               59.70 TL
```

İndirimsiz siparişlerde `0 / 100` de zaten 0 olduğundan sonuç aynı çıkar; bu yüzden hata yalnızca indirimli satırlarda görünüyor. Ayrıca bu, önceki "özellikle indirimli ürünlerde" şikâyetiyle tutarlı: %1–99 arası **her** indirim bu satırda yok sayılıyor, sadece %100 tesadüfen doğru çalışıyor.

Düzeltme tek satır: `indirimYuzde / 100.0` (veya indirimli senaryoları testlere ekleyip öyle düzeltmek). Ne zaman istersen başlarım.