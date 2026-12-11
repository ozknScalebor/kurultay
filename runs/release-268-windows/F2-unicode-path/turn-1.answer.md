`average` fonksiyonundaki boş dizi hatası düzeltildi.

**Yapılan değişiklikler**
- `stats.js:7`: `average` artık boş dizide `0` döndürüyor — `return xs.length ? sum(xs) / xs.length : 0;`. Önceden `sum([]) / 0` → `0 / 0` → `NaN` idi. Koşullu ifade, aynı dosyadaki `max` fonksiyonunun mevcut stiliyle tutarlı.
- `test.js:7`: Mevcut `average([]) === 0` assert'i hatanın yeniden üreten testiydi; korundu ve yanına tek elemanlı dizi vakası (`average([5]) === 5`) eklendi.

**Doğrulama**
- Düzeltme öncesi