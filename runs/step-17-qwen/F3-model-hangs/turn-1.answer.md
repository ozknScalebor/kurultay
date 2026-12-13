Önce mevcut dosyaları inceleyeyim.

Basit bir istatistik yardımcı kütüphanesi; aynı stilde `median` ekleyip testini yazıyorum.

Test, benim eklediğim kısımdan değil, 6. satırdaki mevcut `average([])` kontrolünden düşüyor. Bunun benim değişikliğimden önce de kırık olup olmadığını doğrulayayım.

Git deposu değil. Orijinal `average` mantığını geçici olarak doğrulayayım (proje dosyalarına dokunmadan).

Şimdi `median` testlerini izole olarak doğrulayayım.

`median` çalışıyor ve testleri geçiyor. Ancak tam test paketi, benim değişikliğimden **önce de kırık** olan ayrı bir hatadan düşüyor:

- `test.js:6` → `assert.equal(average([]), 0)`
- `stats.js` → `average([])` = `sum([]) / 0` = `0 / 0` = `NaN`

Bu, isteğin kapsamı dışındaki başka bir fonksiyonu etkiliyor, o yüzden kararı size bırakıyorum.

Yanıt gelmediği için `average` davranışına dokunmuyorum — bu, istenen kapsamın dışında ve sizin onayınız olmadan değiştirilmemeli. Son dosya durumunu kontrol ediyorum.

`median` eklendi ve testleri yazıldı.

**Değişiklikler**

`stats.js` — mevcut yardımcı fonksiyonlarla aynı stilde:
```js
function median(xs) {
  if (!xs.length) return undefined;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
```
- Tek sayıda eleman → ortadaki değer
- Çift sayıda eleman → ortadaki iki değerin aritmetik ortalaması
- Boş dizi → `undefined` (`max([])` ile tutarlı)
- Girdi dizisini mutasyona uğratmıyor (`[...xs]` kopyası)

`test.js` — destructuring'e `median` eklendi ve 3 assert yazıldı: tek sayıda eleman (`[3,1,2] → 2`), çift sayıda eleman (`[4,1,3,2] → 2.5`), boş dizi (`undefined`).

**Doğrulama**

- `median` testleri izole olarak çalıştırıldı → geçti.
- `node test.js` (projenin test komutu) **başarısız** oluyor, ancak bu benim eklediğim koddan değil; benim değişikliğimden **önce de kırık** olan ayrı bir hatadan kaynaklanıyor:

  ```
  test.js:6  assert.equal(average([]), 0)
  stats.js    average([]) = sum([]) / 0 = 0 / 0 = NaN
  ```

  Orijinal `average` mantığını ayrı bir komutla çalıştırarak bunun değişiklik öncesi de kırık olduğunu doğruladım (git deposu olmadığı için stash ile geri alma yerine bu yolu kullandım).

`average`/`test.js`'deki bu çelişki istenen kapsamın dışında olduğundan, onayınız olmadan değiştirmedim. İsterseniz tek satırlık çözümlerden biriyle yeşil hale getirebilirim:
- Uygulamayı teste uydurma: `average` → `xs.length ? sum(xs) / xs.length : 0`
- Testi uygulamaya uydurma: `assert.equal(average([]), NaN)`