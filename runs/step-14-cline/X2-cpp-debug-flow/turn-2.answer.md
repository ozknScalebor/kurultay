Bulduğum neden bu tabloyu birebir açıklıyor. Geçici klasörde küçük bir kontrol programıyla canlı olarak da doğrulayayım (yine proje dosyalarına dokunmadan):

Evet, bulduğum neden bu tabloyu tam olarak açıklıyor. Az önce canlı doğrulama da bunu kanıtladı:

```
10 eklendi  -> ekranda:  1.25
20 eklendi  -> ekranda:  3.75
30 eklendi  -> ekranda:  7.50    <- sizin gördüğünüz değer
beklenen sonuc: 20.00
```

## Hesap üzerindenn doğrulama

`src\ring.hpp` içindeki hatalı satır (`return sum / N;`) ile:

- Toplam: 10 + 20 + 30 = **60**
- Beklenen: 60 ÷ `count_` = 60 ÷ **3** = **20** ✓
- Kodun yaptığı: 60 ÷ `N` = 60 ÷ **8** = **7.5** ✗ — sizin ekranda gördüğünüz sayının aynısı.

Üstelik ilk iki adım da tutarlı: 10 ÷ 8 = 1.25, sonra 30 ÷ 8 = 3.75. Yani açılıştan sonraki her ara değeri de bu tek hata üretiyor.

## "Sekiz ölçüm dolduktan sonra doğru" kısmı da aynı nedenle

`N = 8` sabit. Halka dolduğunda `count_` da 8'e eşit oluyor; bu noktada `sum / N` ile doğru olan `sum / count_` aynı sonucu verdiği için değer "kendiliğinden" düzeliyor ve artık kalıcı olarak doğru kalıyor (`count_` hiç 8'in altına inmiyor). Kısacası:

- **Dolmadan önce** → gösterim gerçek değerin `count_/8` katı (3 örnekken 3/8 → 20 × 3/8 = 7.5)
- **Dolduktan sonra** → gösterim tamamen doğru

Teşhis net: hata `ring.hpp` 25. satırında, bölenin sabit `N` yerine o anki örnek sayısı `count_` olması gerekiyor. İstediğiniz gibi proje dosyalarında **hiçbir değişiklik yapmadım** — düzeltmeyi (tek satırlık `sum / count_` + kısmen dolu halka için eksik test vaka) uygulamamı isterseniz hazırım.