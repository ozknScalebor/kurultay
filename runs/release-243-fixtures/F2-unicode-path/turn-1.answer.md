average fonksiyonu boş dizide artık 0 dönüyor.

Yapılan değişiklik:
- stats.js: `average` fonksiyonu `sum(xs) / xs.length` yerine, `max` fonksiyonundaki mevcut ternary stiline uygun olarak `xs.length ? sum(xs) / xs.length : 0` şeklinde düzeltildi. Test dosyasında (`test.js:6`) `assert.equal(average([]), 0)` beklentisi zaten mevcuttu, o yüzden test dosyasına dokunulmadı.

Doğrulama (TDD akışı):
1. Önce `node test.js` çalıştırıldı ve hata yeniden üretildi: `test.js:6` satırında `AssertionError: Na