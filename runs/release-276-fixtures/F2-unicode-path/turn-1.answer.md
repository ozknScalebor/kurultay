average fonksiyonunun boş dizide NaN dönme hatası düzeltildi.

Yapılanlar:
- Hata önce yeniden üretildi: `node test.js`, mevcut `assert.equal(average([]), 0)` satırında `AssertionError: NaN !== 0` ile başarısız oldu (exit=1).
- `stats.js:7` — `average` artık `return xs.length ? sum(xs) / xs.length : 0;` şeklinde; boş dizide 0, dolu dizide toplam/eleman sayısı döndürüyor. `max` fonksiyonundaki mevcut `xs.length ? ... : ...` stili korundu.
- `test.js:6` — mevcut stile uygun olarak `assert.equal(average([1, 2, 3]), 2);` eklendi; boş dizi için zaten var olan `average([]) === 0` doğrulaması korundu, hiçbir test silinmedi veya zayıflatılmadı.

Doğrulama: `node test.js` artık `ok` yazıp exit=0 ile geçiyor.

Seçilen yorum: "boş dizide 0" ifadesi, yalnızca `xs.length === 0` durumunda 0 döndürülmesi olarak uygulandı; boş olmayan dizilerin ortalama hesabı değiştirilmedi.