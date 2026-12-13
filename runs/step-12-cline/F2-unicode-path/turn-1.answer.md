Önce projedeki `average` fonksiyonunu bulayım ve test dosyasını inceleyeyim.

`stats.js` içindeki `average` fonksiyonu boş dizide `0 / 0` yani `NaN` dönüyor; `test.js` zaten `average([])` için `0` bekliyor. Dosyaları okuyup düzelteyim.

Sorun net: `sum([])` → `0`, `0 / 0` → `NaN`. Dosyadaki `max` fonksiyonundaki ternary stiline uygun şekilde boş dizi kontrolü ekleyeceğim:

Şimdi testleri çalıştırıp doğrulayayım:

Test geçti. Dosyanın son halini de kontrol edeyim:

Düzeltme tamamlandı. ✅

## Yapılan değişiklik

**`D:\a\_temp\run-work\unicode\çalışma alanı\kütüphane projesi\stats.js`** — `average` fonksiyonu:

```js
// Önce
function average(xs) {
  return sum(xs) / xs.length;   // boş dizide: 0 / 0 → NaN
}

// Sonra
function average(xs) {
  return xs.length ? sum(xs) / xs.length : 0;   // boş dizide: 0
}
```

## Doğrulama

- `node test.js` çalıştırıldı → `ok` çıktısıyla tüm testler geçti. Zaten `test.js` içindeki `assert.equal(average([]), 0)` satırı bu davranışı bekliyordu.
- Kod, aynı dosyadaki `max` fonksiyonundaki (`xs.length ? ... : undefined`) mevcut ternary stiline uygun şekilde yazıldı; `sum`, `max` ve dışa aktarımlar olduğu gibi bırakıldı.