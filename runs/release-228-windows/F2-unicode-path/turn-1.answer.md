`average` fonksiyonu boş dizide `0 / 0 = NaN` döndürüyordu; artık boş dizi için 0 döndürüyor.

Değişiklik: stats.js — `average` tek satırlık bir koruma aldı: `return xs.length ? sum(xs) / xs.length : 0;` (mevcut `max`'in boş dizi korumasıyla aynı stil).

Doğrulama:
- Düzeltmeden önce `node test.js` çalıştırıldı ve hata yeniden üretildi: test.js:6'da `NaN !== 0` AssertionError. Kurultay'ın bahsettiği dokunulmamış projedeki fail tam olarak buydu ve alt görevim kapsamındaydı; bu tek fail düzeltmeyl