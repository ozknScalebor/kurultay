`stats.js` dosyasındaki `average` fonksiyonunu inceleyip düzelteyim.

Test zaten `average([])` için `0` bekliyor; fonksiyonu düzeltiyorum.

Düzeltildi. `stats.js` içindeki `average` artık boş dizide `0` dönüyor:

```js
function average(xs) {
  return xs.length ? sum(xs) / xs.length : 0;
}
```

`node test.js` çalıştı — `ok`, tüm testler geçiyor.