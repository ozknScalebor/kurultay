`median` fonksiyonu eklendi ve testleri yazıldı.

**Değişiklikler:**
- `stats.js`: `median(xs)` eklendi ve `module.exports`'a dahil edildi. Dizinin kopyasını sayısal olarak sıralar (girdi dizisi değişmez); tek uzunlukta orta elemanı, çift uzunlukta iki orta elemanın aritmetik ortalamasını döndürür. Boş dizide `undefined` döner — mevcut `max([])` davranışıyla tutarlı olması için bu okuma seçildi.
- `test.js`: mevcut assertion stiline uygun dört test eklendi: `median([3, 1, 2]) === 2` (sırasız, te