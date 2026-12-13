Evet, tam olarak açıklıyor. Hesaplayalım (`sum / count_` olması gerekirken `sum / N` yapılıyor):

- Gelen: 10 + 20 + 30 → `sum = 60`, `count_ = 3`
- Ekranda görünen: 60 / **8** = **7,5** (bug)
- Beklenen: 60 / **3** = **20**

Ring 8 örnekla dolduktan sonra `count_ == 8 == N` olduğu için bölme yanlışlıktan kurtuluyor ve değerler düzeliyor. 7,5 gibi tuhaf bir ara değer görünmesi de bunun tesadüf değil, doğrudan bu hatanın izi: bölünen, tutulan örnek sayısı (`count_`) değil, kapasite (`N`).