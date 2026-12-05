T1 tamamlandı.

**Değişiklikler**
- `stats.js`: Saf `median(xs)` fonksiyonu eklendi ve `module.exports` içine `median` dahil edildi. Tek sayıda eleman varsa ortadaki değer, çift sayıda eleman varsa iki ortadaki değerin aritmetik ortalaması döner. Sıralama, girdi dizisini mutasyona uğratmamak için kopyası üzerinde yapılır.
- `test.js`: Mevcut stile uygun 5 median testi eklendi: sırasız tek sayıda eleman (`[3,1,2] → 2`), çift sayıda eleman (`[4,1,3,2] → 2.5`), tek eleman (`[5] → 5`), negatifler (`