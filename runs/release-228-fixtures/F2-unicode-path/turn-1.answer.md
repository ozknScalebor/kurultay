Görev tamamlandı: `average` fonksiyonu boş dizide artık 0 dönüyor.

Değişiklik:
- stats.js:6 — `average` artık `xs.length ? sum(xs) / xs.length : 0` şeklinde boş diziye özel 0 döndürüyor (önceki davranış `sum([]) / 0` → NaN idi). Mevcut stil (`max`'taki koşullu ifade) korunarak tek satırlık en küçük düzeltme yapıldı; `sum` ve `max` değişmedi.

Doğrulama:
- Test beklentisi (`assert.equal(average([]), 0)` — strict equal) test.js'te zaten mevcuttu; değişiklik öncesi `node test.js` bu satırda `NaN !