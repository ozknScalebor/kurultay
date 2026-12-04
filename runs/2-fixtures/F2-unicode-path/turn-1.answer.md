Hata, stats.js'teki average fonksiyonunun `sum(xs) / xs.length` hesabı yapmasıydı: boş dizide 0/0 = NaN dönüyordu.

Yapılan değişiklik (tek dosya, tek satır): stats.js'te average artık `xs.length ? sum(xs) / xs.length : 0` döndürüyor — boş dizi 0, dolu dizi toplam/uzunluk. Bu, aynı dosyadaki max fonksiyonunun boş-dizi için kullandığı ternary stiliyle uyumlu.

Test: Hatayı önce mevcut test.js'teki `assert.equal(average([]), 0)` satırıyla yeniden ürettim (assert/strict ile NaN !== 0, exit=1). Yeni