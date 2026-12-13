Evet, birebir açıklıyor. Aynı hesabı sırayla uygulayalım (`sum / N` kodu, N = 8):

| Adım | Gelen örnek | sum | count_ | Ekranda: sum/8 | Beklenen: sum/count_ |
|---|---|---|---|---|---|
| 1 | 10 | 10 | 1 | 1.25 | 10 |
| 2 | 20 | 30 | 2 | 3.75 | 15 |
| 3 | 30 | 60 | 3 | **7.5** | **20** |

Üçüncü örnek sonrası: `sum = 10+20+30 = 60`; kod `60/8 = 7.5` gösteriyor, olması gereken `60/3 = 20`. Gördüğün 7.5 ile tam uyuşuyor — yani bug yalnızca teorik değil, senin verinle de doğrulanmış durumda.

"8 ölçümden sonra doğru" olması da aynı nedenin diğer yüzü: 8. örnekle `count_ == N` olduğundan bölen artık aynı anlama geliyor, çarpanson 1'e oturuyor. Açılıştan itibaren ekranın `gerçek ortalama × count_/8` eğrisini izlediği (1.25 → 3.75 → 7.5 → …) senkronu tutuyor.

Hâlâ hiçbir değişiklik yapılmadı. Düzeltme tek satır (`return sum / count_;`); istediğinde uygulayıp kısmi-dolu ring için de bir test eklerim.