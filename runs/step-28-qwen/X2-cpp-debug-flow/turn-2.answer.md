İyi bir kontrol sorusu — önce cevabı koda ve aritmetiğe karşı doğrulayayım. Elimdeki başlıklarla 10, 20, 30'u gerçekten besleyip ne gösterdiğini çalıştırarak test edeceğim (projeye kalıcı hiçbir şey eklemeyeceğim, geçici dosyaları sileceğim).

g++ mevcut (`C:\mingw64\bin\g++.exe`). Şimdi hipotezi gerçek kodla doğrulayacağım: küçük, geçici bir test programıyla (a) sadece 10,20,30 beslenince ne gösterildiğini, (b) başa/sona bir fazlalık 0 karışınca ne gösterildiğini ölçeceğim.

Doğrulama çok net bir sonuç verdi — ve dikkatimi çeken bir şeyi de düzeltmemi sağladı: toplam aslında 10+20+30 = **60**, yani ekrandaki 7.5 = 60/8, beklediğin 20 = 60/3. Tek fark bölen. Önce geçici dosyaları temizleyip hafıza notumu kontrol ediyorum.

Hafıza notu doğruydu, üzerine bugünkü doğrulamayı ekliyorum; sonra özetliyorum.

Evet — bulduğum neden bunu **tamamen** açıklıyor, sayılar birebir tutuyor. Kod hâlâ değiştirilmedi.

## Aritmetik birebir eşleşiyor

10 + 20 + 30 = **60**. Beklediğin 20, bu toplamın örnek sayısına bölümü (60 / **3**); gördüğün 7.5 ise aynı toplamın kapasiteye bölümü (60 / **8**). Tek fark bölen — `src\ring.hpp` satır 25'teki `return sum / N;` hatası.

| Gelen örnek | Toplam | Ekranda (÷8) | Beklenen (÷3) |
|---|---|---|---|
| 10 | 10 | 1.25 | 10 |
| 20 | 30 | 3.75 | 15 |
| 30 | 60 | **7.5** | **20** |

## Gerçek kodla doğruladım

Bulguları koda karşı sınamak için geçici bir program derleyip çalıştırdım (g++ ile; iş bitince geçici dosyaları sildim, projede hiçbir değişiklik yok). 10, 20, 30'u ve ardından 30'luk örnekleri beslediğimde kodun ürettiği ekran dizisi:

```
1.25  3.75  7.5  11.25  15  18.75  22.5  26.25
```

3. değer tam olarak **7.5** — senin gördüğün sayı. Ve 8. örnekten itibaren `count_ == N` olduğundan bölen kendiliğinden eşitleniyor, değerler doğru hale geliyor: "sekiz ölçümden sonra düzeliyor" gözlemi de aynı tek hata tarafından açıklanıyor.

Bir de şunu netleştirdim: 7.5'i açıklamak için ikinci bir kusur gerekmiyor (örneğin "açılışta filtreye fazladan bir 0 besleniyor" gibi alternatifleri eledim — o senaryoda dizinin başında 0 görünürdü). Sorun yalnızca `average()` içindeki bölen.

İstersen düzeltmeyi yapayım: bölmeyi `sum / count_` yapmak + `tests\test_ring.cpp`'ye kısmi dolu halka testi eklemek (bu test senaryosu şu an kapsam dışında olduğundan hata testlerden kaçmıştı).