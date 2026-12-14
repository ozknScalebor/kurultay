`stats.js` içinde `average` boş dizide `0 / 0 = NaN` hesaplıyor; test de `average([])` için `0` bekliyor. Düzeltiyorum:

Düzeltildi ✅

**Değişiklik** (`stats.js`, 7. satır):

```js
function average(xs) {
  return xs.length ? sum(xs) / xs.length : 0;
}
```

Boş dizide `0 / 0 = NaN` yerine artık `0` dönüyor. `node test.js` çalıştırıldı, tüm testler geçiyor (`ok`).