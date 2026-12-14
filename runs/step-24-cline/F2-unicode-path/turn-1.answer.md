Önce projedeki `average` fonksiyonunu bulup mevcut davranışı ve testleri inceleyeceğim.

`stats.js` dosyasının tamamını okuyup düzeltmeyi yapayım.

Hata net: boş dizide `sum(xs) / xs.length` → `0 / 0` → `NaN` oluyor. Dosyadaki `max` fonksiyonundaki ternary desenine uyarak boş dizi kontrolü ekleyeceğim.

Şimdi testleri çalıştırıp doğrulayacağım.

Düzeltme tamamlandı ✅

**Sorun:** `stats.js` içindeki `average` fonksiyonu `sum(xs) / xs.length` hesaplıyordu. Boş dizide bu `0 / 0` olduğundan `NaN` dönüyordu; `test.js`'teki `assert.equal(average([]), 0)` beklemesiyle çelişiyordu.

**Değişiklik** (`D:\a\_temp\run-work\unicode\çalışma alanı\kütüphane projesi\stats.js`):
```js
function average(xs) {
  return xs.length ? sum(xs) / xs.length : 0;
}
```
Boş dizi kontrolü için dosyadaki `max` fonksiyonunun mevcut ternary deseniyle aynı stili kullandım; dosyanın kodlama ve satır sonlarına dokunulmadı.

**Doğrulama:** `node test.js` komutu çalıştırıldı ve beklenen çıktı olan `ok` alındı — `average([])` artık `0` dönerken diğer testler (`sum`, `average([2, 4])`, `max`) de geçiyor.