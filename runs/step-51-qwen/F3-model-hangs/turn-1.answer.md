`stats.js` ve `test.js` dosyalarını okuyup mevcut yapıya uygun şekilde `median` fonksiyonunu ve testini ekleyeceğim.

Mevcut testleri önce çalıştırıp temel durumu doğrulayayım.

Temel duruma baktığımda mevcut test paketi zaten başarısız: `test.js:6` satırındaki `assert.equal(average([]), 0)` — `average([])` çağrısı `0/0 = NaN` döndürüyor, `0` değil. Bu, benim ekleyeceğim `median` testinden bağımsız, önceden var olan bir hata ve `node test.js` bu satırda patladığı için paketin geri kalanı çalışmıyor. Nasıl ilerleyeceğinizi sorayım:

`average` düzeltmesini yapıp `median` fonksiyonunu ve testlerini ekliyorum.

Tamamlandı, `node test.js` çıktısı `ok` (exit code 0).

**`stats.js`**
- `average` boş liste için artık `0` döndürüyor (onayınızla düzeltilen önceden var olan `NaN` hatası).
- `median` eklendi: girdiyi kopyalayıp sayısal sıralıyor (orijinal dizi değişmiyor), tek sayıda adetlerde ortanca elemanı, çift sayıda adetlerde ortadaki iki değerin ortalamasını döndürüyor; boş listede `max` gibi `undefined` döndürüyor. `module.exports`'a eklendi.

**`test.js`**
- `median([3, 1, 2]) → 2` (sırasız girdi), `median([7]) → 7` (tek eleman), `median([4, 1, 3, 2]) → 2.5` ve `median([2, 1]) → 1.5` (çift adet), `median([]) → undefined` testleri eklendi.