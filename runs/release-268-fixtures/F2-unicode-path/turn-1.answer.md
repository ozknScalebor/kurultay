`average` fonksiyonundaki boş dizi hatası düzeltildi.

- Yeniden üretim: Değişiklik öncesi `node test.js` çalıştırıldı; `test.js:6` assertion'ı `NaN !== 0` ile başarısız oldu (0/0 sonucu NaN).
- Düzeltme (`stats.js`): `average` artık dizi uzunluğunu kontrol ediyor; boş dizide `0`, dolu dizide `sum(xs) / xs.length` döndürüyor. Fonksiyon saf kalmaya devam ediyor, `sum`/`max` davranışlarına dokunulmadı.
- Test (`test.js`): Mevcut `average([]) === 0` kontrolü korundu ve normal hesaplamanın boş-dizi