Görev tamamlandı: `average` fonksiyonu boş dizide artık 0 döndürüyor.

Yapılan değişiklik:
- stats.js:6-8 — `average(xs)` gövdesi `sum(xs) / xs.length` yerine `xs.length ? sum(xs) / xs.length : 0` oldu. Eskiden boş dizide `0 / 0 = NaN` dönüyordu; dosyadaki `max` fonksiyonunun mevcut ternary stiliyle aynı biçimde boş dizi durumu açıkça ele alındı.

Doğrulama:
- Değişiklikten önce `node test.js` koşturuldu; test.js:6'daki mevcut `assert.equal(average([]), 0)` iddiası `NaN !== 0` ile başarısız oldu