average fonksiyonunun boş dizide NaN döndürmesi düzeltildi.

Değişiklik:
- stats.js: `average(xs)` artık `xs.length ? sum(xs) / xs.length : 0` — boş dizide 0 döndürüyor. Projenin mevcut stilini izleyerek (`max` fonksiyonundaki gibi ternary guard) tek satırlık en küçük değişiklik yapıldı; `sum` ve `max` fonksiyonlarına dokunulmadı.
- test.js: Mevcut `average([]) === 0` testi korundu ve yanına `average([5]) === 5` eklendi (mevcut assert.equal stilinde) — erken dönüşün normal tek elemanlı diziyi et