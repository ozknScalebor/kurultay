Görev tamamlandı: `average` artık boş dizide 0 dönüyor.

**Yapılan değişiklik:**
- `stats.js` (6-9. satırlar): `average(xs)` fonksiyonuna boş dizi koruması eklendi — `xs.length === 0` durumunda `0` döndürülüyor, aksi halde önceki davranış (`sum(xs) / xs.length`) aynen korunuyor. `sum` ve `max` hiç değiştirilmedi; `max([])` sözleşmesi (`undefined`) bilinçli olarak dokunulmadan bırakıldı.

**Doğrulama (önce fail, sonra pass):**
1. Değişiklikten önce `node test.js` çalıştırıldı → test.js:6'daki `as