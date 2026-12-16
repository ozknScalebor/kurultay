`stats.js` dosyasına bakıp `average` fonksiyonunu düzelteyim.

Test zaten `average([])` için 0 bekliyor. `stats.js`'i düzeltiyorum:

Düzeltildi. `stats.js` içindeki `average` artık boş dizide 0 döndürüyor:

```js
function average(xs) {
  return xs.length ? sum(xs) / xs.length : 0;
}
```

`node test.js` çalıştırıldı — çıktı `ok`, testler geçti.