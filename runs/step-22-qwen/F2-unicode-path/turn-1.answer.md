`stats.js` dosyasına bakıp `average` fonksiyonunu düzelteyim.

Test zaten `average([])` sonucunun 0 olmasını bekliyor. Fonksiyonu düzeltiyorum:

Düzeltildi. `stats.js` içindeki `average` fonksiyonu artık boş dizide 0 dönüyor:

```js
function average(xs) {
  return xs.length ? sum(xs) / xs.length : 0;
}
```

Testler geçti (`node test.js` → `ok`, çıkış kodu 0). `test.js` zaten `average([])` için 0 beklediği için ek test gerekmedi.