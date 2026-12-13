Önce mevcut dosyaları inceleyeyim.

Basit bir istatistik yardımcı modülü; mevcut stile uyarak `median` ekleyip testini yazıyorum.

`median` eklendi ve testler geçti (`node test.js` → `ok`, exit code 0).

**stats.js**
```js
function median(xs) {
  if (!xs.length) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
```
- Tek sayıda eleman → ortadaki değer, çift sayıda → ortadaki ikinin aritmetik ortalaması.
- Boş dizi → `0` (modüldeki `average` davranışıyla tutarlı).
- Girdi dizisini mutasyona uğratmıyor (kopya üzerinde sıralama).

**test.js** — `median([3, 1, 2])`, `median([4, 1, 3, 2])`, `median([])` ve girdi dizisinin değişmediğini doğrulayan `assert.deepEqual` eklendi; `median` de `require` listesine dahil edildi.