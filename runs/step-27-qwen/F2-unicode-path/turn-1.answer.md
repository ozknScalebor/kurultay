`average` fonksiyonunu bulup düzelteyim — önce ilgili dosyaları okuyorum.

Test zaten `average([])` değerinin 0 olmasını bekliyor; fonksiyonu boş dizi kontrolüyle düzeltiyorum.

Düzeltildi. `stats.js` içindeki `average` artık boş dizide 0 dönüyor:

```js
function average(xs) {
  return xs.length ? sum(xs) / xs.length : 0;
}
```

`node test.js` çalıştı — çıktı `ok`, tüm testler geçti (boş dizi testi dahil).