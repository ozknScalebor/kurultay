Evet, tam açıklıyor. Hatalı kod ortalamayı `sum / N` ile hesapladığı için (N=8):

- 10 geldikten sonra: 10/8 = **1.25**
- 20 geldikten sonra: (10+20)/8 = **3.75**
- 30 geldikten sonra: (10+20+30)/8 = **7.5** ← gördüğün değer

Beklediğin 20 ise doğru hesap olan `sum / count_` ile çıkar: 60/3 = 20.

Yani "sum sadece dolu örnekler üzerinden toplanıyor ama sabit 8'e bölünüyor" hatası, 7.5 değerini birebir üretiyor. Halka 8 örnek olunca `count_ == N` olduğu için bölümler eşleşiyor ve değerler düzeliyor — gördüğün davranışla tam uyumlu.