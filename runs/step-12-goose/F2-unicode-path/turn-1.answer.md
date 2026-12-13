Sorun net: `average` boş dizide `0 / 0` yani `NaN` hesaplıyor. Test zaten `average([])` için `0` bekliyor. Düzeltiyorum:

Düzeltildi. ✅

**Değişiklik** (`stats.js`):

```js
// Önce
function average(xs) {
  return sum(xs) / xs.length;   // boş dizi → 0/0 → NaN
}

// Sonra
function average(xs) {
  return xs.length ? sum(xs) / xs.length : 0;
}
```

`test.js` zaten `average([])` için `0` bekliyordu; test çalıştırıldı: `node test.js` → **ok** ✅