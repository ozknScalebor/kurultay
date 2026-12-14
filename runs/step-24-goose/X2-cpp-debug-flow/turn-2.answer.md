Evet, açıklıyor — tam olarak rakamlarınıza uyuyor.

Ekranda **7.5** gördüğünüz an, üç örnek geldikten sonraki durum (`count_ = 3`, `N = 8`):

```
sum = 10 + 20 + 30 = 60
average() = sum / N = 60 / 8 = 7.5   ← hatalı satır
beklenen = 60 / count_ = 60 / 3 = 20 ✓
```

Yani `average()` içindeki `return sum / N;` satırı, 60 toplamını olması gereken 3 yerine 8'e bölüyor; 7.5 tam olarak bu hatanın çıktısı. Zincirin tamamı:

| Gelen örnek | `count_` | `sum` | Ekranda görünen (`sum/8`) | Olması gereken (`sum/count_`) |
|---|---|---|---|---|
| 10 | 1 | 10 | 1,25 | 10 |
| 20 | 2 | 30 | 3,75 | 15 |
| 30 | 3 | 60 | **7,5** | **20** |

Sekizinci ölçüden itibaren `count_ == N` olduğu için iki bölme aynı sonucu verir — bu yüzden "8 ölçüm dolduktan sonra değerler doğru" gözlemiyle de birebir tutarlı. Not: beklediğiniz 20, yalnızca 3. örnekten sonra ortalama *son üç örneğin* ortalaması olarak tanımlanıyorsa doğru; o an ekranda toplam ortalamaya bakıyorsanız zaten 20 gelir.

Düzeltme yine tek satır: `sum / N` yerine `sum / count_`. Hâlâ hiçbir şeye dokunmadım — onaylarsanız düzeltirim ve dolmamış halkayı da test eden bir vaka eklerim.