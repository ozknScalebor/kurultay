**Yapılan değişiklikler**

- `stats.js`: `median(xs)` fonksiyonu eklendi ve `module.exports` içine `median` dahil edildi. Davranış: dizi kopyalanı sayısal olarak sıralanıyor (girdi dizisi mutasyona uğramıyor); tek elemanlı/tek sayıda eleman için orta eleman, çift sayıda eleman için iki orta elemanın aritmetik ortalaması döndürülüyor. Boş dizi için `undefined` dönüyor (mevcut `max([])` sözleşmesiyle tutarlı).
- `test.js`: `median` import edildi ve mevcut testlerin stilinde (`assert.equal`) testle