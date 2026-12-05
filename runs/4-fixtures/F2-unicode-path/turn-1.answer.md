Görev: average fonksiyonunun boş dizide NaN dönmesi hatası düzeltildi.

Değişiklik: stats.js içindeki average fonksiyonu `sum(xs) / xs.length` yerine artık `xs.length ? sum(xs) / xs.length : 0` döndürüyor; boş dizide 0 döner. Bu, aynı dosyadaki max fonksiyonundaki mevcut ternary desenine uyuyor. test.js'e dokunulmadı — boş dizi davranışını kapsayan test (test.js:6, `assert.equal(average([]), 0)`) zaten mevcuttu ve korunmuştur; ek test gerekmedi.

Doğrulama: Önce `node test.js` çalıştırıldı ve ha