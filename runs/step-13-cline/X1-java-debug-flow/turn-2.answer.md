Evet, beklediğimle birebir örtüşüyor — ama yine de senin verdiğin tam rakamlarla canlı doğrulayayım. Planım: (1) mevcut kodu derleyip senin örneğini (19,90 TL × 3, %15) gerçek sınıflarla çalıştırmak, (2) doğru matematiğin (59,70 × 0,85 = 50,745) kodun yuvarlama davranışıyla ne vereceğini de göstermek, (3) geçici demo dosyasını silmek. Projeye dokunmuyorum.

Evet, bulduğum neden bu örneği tam olarak açıklıyor — rakamlar birebir örtüşüyor ve senin örneğinle canlı doğruladım (projeye yine dokunmadım; demo geçici klasörde çalıştı, silindi).

## Senin örneğinin eşleşmesi: 19,90 TL × 3 adet, %15 indirim

**Mevcut (hatalı) kodda olan:** `Kalem.tutar()` içinde `indirimYuzde / 100` tam sayı bölmesi olduğu için `15 / 100 = 0` çıkar → `1 - 0 = 1` → indirim **tamamen yok sayılır** ve satır, brut tutara eşit çıkar:

```
3 x 19.90 TL, 15% indirim:
current toplam() = 59.7
Kitap        x3      59.70 TL      <-- özette gören değer
Toplam               59.70 TL
```

Yani müşterinin gördüğü **59,70 TL**, aslında indirimsiz toplam: `3 × 19,90 = 59,70`. Özet satırı da `Toplam` satırı da `k.tutar()`'dan beslendiği için ikisi aynı yanlış değeri gösteriyor.

**Olması gereken:** `59,70 × (1 − 0,15) = 50,745` → kuruşa yuvarlayınca **50,75 TL** — müşterinin beklediği değer. Demo, `indirimYuzde / 100.0` olacak şekilde düzeltildiğinde bu hesaplama yolunun (önce `brut`, sonra çarpan) bu senaryoda tam olarak **50,75** ürettiğini de doğruladı:

```
correct math raw value = 50.745
correct math, rounded like toplam() does = 50.75
```

## Neden "indirimsiz siparişler doğru" deniyor

%0 indirimde `0 / 100` zaten 0 olduğundan hata hiçbir etki yapmıyor; hesap doğru. Hata yalnızca %1–%99 arası indirimlerde kendini gösteriyor (o aralıkta bölme sonucu hep 0'a yuvarlanıyor; %100 ise tek "doğru çalışan" durum). %15 tam da bu aralıkta — dolayısıyla senin örneğin, `Kalem.java` satır 26'daki tam sayı bölmesi hatasının tipik bir mahsulü.

## Özet

| Değer | Kaynağı |
|---|---|
| 59,70 TL (özetteki) | Hata: indirim yok sayıldı → brut `3 × 19,90` |
| 50,745 → 50,75 TL (beklenen) | Doğru hesap: `brut × (1 − 15/100.0)` |
| İndirimsiz siparişler doğru | `%0` durumunda hata etkisiz |

Düzeltme tek karakterlik: `indirimYuzde / 100` → `indirimYuzde / 100.0`. İstersen onayında bunu uygulayıp, senin bu örneğin dahil (%15'li 3×19,90 = 50,75) birkaç indirimli testi `SiparisTest`'e ekleyerek çalıştırayım.