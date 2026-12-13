Evet, tam olarak açıklıyor — ama isterseniz bu somut örnekle birlikte canlı olarak da doğrulayayım. Sadece geçici klasördeki demo üzerinden hesap yapıyorum, projeye dokunmuyorum:

 Simplification: instead of editing bytecode, compute toplam manually: t = tutar loop. Let me just print Math.round(dogru*100)/100.0 with dogru=50.745 from Demo2 logic. Simpler one-liner class: public class Demo3 { main: double dogru = 19.90 * 3 * (1 - 15/100.0); System.out.println(Math.round(dogru*100)/100.0); } — that mirrors toplam()'s rounding on the fixed line total. Good enough and honest, since after fix toplam() sums this single line and rounds the same way.</think><5e9c7f0d>

İlk komut eksik/yanlış gitti; Demo3'ü düzgün yazıp tek komutta çalıştırıyorum:

Evet — bulduğum neden bu örneği birebir açıklıyor ve canlı doğrulama da bunu teyit etti. Projeye yine dokunmadım; hesaplar geçici klasördeki demolarla yapıldı.

## Örneğin çözümlemesi

**Müşterinin verdiği sayılar:** 19,90 TL × 3 = 59,70 TL brüt. %15 indirimle beklenen: 59,70 × (1 − 0,15) = 50,745 → **50,75 TL**. Görünen ise 59,70 TL.

**Kodda olan:** `Kalem.tutar()` içindeki `indirimYuzde / 100` tamsayı bölmesi. `%15`, 1–99 aralığında olduğu için `15 / 100 = 0` çıkar → `(1 - 0) = 1` → indirim **hiç uygulanmıyor**, satır brüt tutardan hesaplanıyor.

**Canlı çıktı (mevcut kodla, 19,90 TL × 3, %15):**

```
Mevcut kodun satir tutari: 59.699999999999996
Kitap        x3      59.70 TL
Toplam               59.70 TL          <-- musteri bunu goruyor
```

**Aynı hesap, bölme düzeltmesiyle (`15 / 100.0`):**

```
dogru hesap = 50.745
ozetin %8.2f formatıyla görüntüsü = 50.75 TL
toplam() yuvarlamasıyla        = 50.75
```

Yani tek satırlık düzeltme sonrasında müşterinin beklediği **50,75 TL** çıkıyor — hem satırda hem de `toplam()`'ın `Math.round(t * 100) / 100.0` zinciriyle Toplam satırında. Şu anki 59,70 TL, indirimin tamamen yok sayılmasının doğal sonucu.

**"İndirimsiz siparişler doğru" da tutarlı:** indirim 0 iken `0 / 100` zaten 0 olduğu için sonuç değişmiyor. Hata yalnızca %1–99 arası indirimlerde kendini gösteriyor; sizin örneğiniz tam o aralıkta.

## Özet

| | Değer |
|---|---|
| Beklenen (indirimli) | 50,75 TL |
| Görünen | 59,70 TL (brüt) |
| Neden | `Kalem.java:26` → `15 / 100` tamsayı bölmesi = 0 |
| Düzeltme sonrası | 50,75 TL (satır ve toplam) |

Kök neden aynı: tek satırlık tamsayı bölmesi hatası. Siz onay verdiğinizde düzeltmeyi ve bir %15 indirimli vaka testini (beklenen 50,75) ekleyebilirim.