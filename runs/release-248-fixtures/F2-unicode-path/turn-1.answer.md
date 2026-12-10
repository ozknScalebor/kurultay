Bug düzeltildi: stats.js'teki average fonksiyonu boş dizide artık 0 dönüyor.

- Değişiklik: stats.js:6-8 — `return sum(xs) / xs.length;` yerine `return xs.length ? sum(xs) / xs.length : 0;` (boş dizi guard'ı, max fonksiyonundaki mevcut stil ile uyumlu).
- Test: test.js'te `assert.equal(average([]), 0)` beklentisi zaten mevcuttu (test.js:6); yeni test eklemeye gerek kalmadı, mevcut testler zayıflatılmadı.
- Doğrulama: Düzeltmeden önce `node test.js` çalıştırıldı ve `NaN !== 0` AssertionError ile